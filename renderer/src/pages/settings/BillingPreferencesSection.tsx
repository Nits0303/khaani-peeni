import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { GripVertical, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Label } from "@renderer/components/ui/label";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { ChangeAwarenessModal } from "@renderer/components/modals/ChangeAwarenessModal";
import { TextInput } from "@renderer/components/forms/TextInput";
import { NumberInput } from "@renderer/components/forms/NumberInput";
import { ToggleSwitch } from "@renderer/components/forms/ToggleSwitch";
import { DiscountsCouponsPreferences } from "@renderer/pages/settings/DiscountsCouponsPreferences";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { ApiError, apiDelete, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import type { OutletApiPayload } from "@renderer/stores/settings-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useAuthStore } from "@renderer/stores/auth-store";
import { cn } from "@renderer/lib/utils";

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[0-9]{1}Z[0-9A-Z]{1}$/;

interface PaymentModeRow {
  id: number;
  name: string;
  isActive: number;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

interface AdditionalChargeRow {
  id: number;
  name: string;
  chargeType: string;
  value: number;
  applyTo: string;
  isActive: number;
  createdAt: string;
  updatedAt: string;
}

const APPLY_LABELS: Record<string, string> = {
  ALL: "All Orders",
  DINE_IN: "Dine-in Only",
  TAKEAWAY: "Takeaway Only",
  DELIVERY: "Delivery Only",
};

export const BillingPreferencesSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const applyFromApi = useSettingsStore((s) => s.applyFromApi);
  const { showSuccess, showError } = useToast();

  const [loading, setLoading] = useState(true);
  const [gstin, setGstin] = useState("");
  const [fssai, setFssai] = useState("");
  const [gstRateDisplay, setGstRateDisplay] = useState("5");
  const [taxMode, setTaxMode] = useState<"EXCLUSIVE" | "INCLUSIVE">("EXCLUSIVE");
  const [taxCalcMode, setTaxCalcMode] = useState<"ON_DISCOUNTED" | "ON_ORIGINAL">("ON_DISCOUNTED");
  const [gstSaving, setGstSaving] = useState(false);
  const [gstAwareOpen, setGstAwareOpen] = useState(false);

  const [paymentModes, setPaymentModes] = useState<PaymentModeRow[]>([]);
  const [dragId, setDragId] = useState<number | null>(null);
  const [pmModal, setPmModal] = useState<{ mode: "add" } | { mode: "edit"; row: PaymentModeRow } | null>(null);
  const [pmName, setPmName] = useState("");
  const [pmSaving, setPmSaving] = useState(false);
  const [pmDelete, setPmDelete] = useState<PaymentModeRow | null>(null);

  const [charges, setCharges] = useState<AdditionalChargeRow[]>([]);
  const [chModal, setChModal] = useState<{ mode: "add" } | { mode: "edit"; row: AdditionalChargeRow } | null>(null);
  const [chName, setChName] = useState("");
  const [chType, setChType] = useState<"PERCENTAGE" | "FLAT">("PERCENTAGE");
  const [chValue, setChValue] = useState("");
  const [chApply, setChApply] = useState("ALL");
  const [chActive, setChActive] = useState(true);
  const [chSaving, setChSaving] = useState(false);
  const [chDelete, setChDelete] = useState<AdditionalChargeRow | null>(null);

  const loadAll = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const [outlet, pm, ac] = await Promise.all([
        apiGet<OutletApiPayload>("/api/settings/outlet", token),
        apiGet<{ paymentModes: PaymentModeRow[] }>("/api/settings/payment-modes", token),
        apiGet<{ additionalCharges: AdditionalChargeRow[] }>("/api/settings/additional-charges", token),
      ]);
      applyFromApi(outlet);
      setGstin(outlet.gstin ?? "");
      setFssai(outlet.fssaiNumber ?? "");
      setGstRateDisplay(String((outlet.gstRate ?? 500) / 100));
      setTaxMode(outlet.taxMode === "INCLUSIVE" ? "INCLUSIVE" : "EXCLUSIVE");
      setTaxCalcMode(outlet.taxCalcMode === "ON_ORIGINAL" ? "ON_ORIGINAL" : "ON_DISCOUNTED");
      setPaymentModes(pm.paymentModes);
      setCharges(ac.additionalCharges);
    } catch (e) {
      showError(getApiErrorMessage(e, "Failed to load billing settings."));
    } finally {
      setLoading(false);
    }
  }, [token, applyFromApi, showError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (pmModal?.mode === "edit") {
      setPmName(pmModal.row.name);
    } else if (pmModal?.mode === "add") {
      setPmName("");
    }
  }, [pmModal]);

  const gstinValid = gstin.trim() === "" || GSTIN_RE.test(gstin.trim().toUpperCase());
  const fssaiValid = fssai.trim() === "" || /^\d{14}$/.test(fssai.trim());
  const gstRateNum = Number.parseFloat(gstRateDisplay);
  const gstRateOk =
    Number.isFinite(gstRateNum) &&
    gstRateNum >= 0 &&
    gstRateNum <= 18 &&
    Math.abs(gstRateNum * 2 - Math.round(gstRateNum * 2)) < 1e-6;

  const taxExample = useMemo(() => {
    const sub = 50000;
    const disc = 5000;
    const rateBps = Math.round(gstRateNum * 100);
    if (!Number.isFinite(gstRateNum) || rateBps < 0) {
      return { discounted: null, original: null };
    }
    const afterDisc = sub - disc;
    const taxOnDiscounted = Math.round((afterDisc * rateBps) / 10000);
    const taxOnSub = Math.round((sub * rateBps) / 10000);
    return {
      discounted: { base: afterDisc, tax: taxOnDiscounted, total: afterDisc + taxOnDiscounted },
      original: { base: sub, tax: taxOnSub, total: sub - disc + taxOnSub },
    };
  }, [gstRateNum]);

  const runGstSave = async (): Promise<void> => {
    if (!token || !gstinValid || !fssaiValid || !gstRateOk) {
      return;
    }
    setGstSaving(true);
    try {
      const body = {
        gstin: gstin.trim() ? gstin.trim().toUpperCase() : "",
        fssaiNumber: fssai.trim() || "",
        taxMode,
        taxCalcMode,
        gstRate: Math.round(gstRateNum * 100),
      };
      const data = await apiPut<OutletApiPayload>("/api/settings/outlet", body, token);
      applyFromApi(data);
      showSuccess("Billing configuration updated.");
      setGstAwareOpen(false);
    } catch {
      showError("Could not save billing configuration.");
    } finally {
      setGstSaving(false);
    }
  };

  const persistPaymentReorder = async (ordered: PaymentModeRow[]): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const res = await apiPut<{ paymentModes: PaymentModeRow[] }>(
        "/api/settings/payment-modes/reorder",
        { orderedIds: ordered.map((r) => r.id) },
        token
      );
      setPaymentModes(res.paymentModes);
      showSuccess("Payment mode order updated.");
    } catch {
      showError("Could not update order.");
      void loadAll();
    }
  };

  const onPmDrop = (targetId: number): void => {
    if (dragId == null || dragId === targetId) {
      return;
    }
    const ids = paymentModes.map((r) => r.id);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) {
      return;
    }
    const next = [...paymentModes];
    const [removed] = next.splice(from, 1);
    next.splice(to, 0, removed);
    setPaymentModes(next);
    void persistPaymentReorder(next);
    setDragId(null);
  };

  const updatePmActive = async (row: PaymentModeRow, active: boolean): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const updated = await apiPut<PaymentModeRow>(
        `/api/settings/payment-modes/${row.id}`,
        { name: row.name, is_active: active ? 1 : 0, sort_order: row.sortOrder },
        token
      );
      setPaymentModes((prev) => prev.map((r) => (r.id === row.id ? updated : r)));
    } catch {
      showError("Could not update payment mode.");
    }
  };

  const savePaymentModeModal = async (): Promise<void> => {
    const name = pmName.trim();
    if (!name || !token) {
      return;
    }
    setPmSaving(true);
    try {
      if (pmModal?.mode === "add") {
        const created = await apiPost<PaymentModeRow>("/api/settings/payment-modes", { name }, token);
        setPaymentModes((prev) => [...prev, created]);
        showSuccess("Payment mode added.");
      } else if (pmModal?.mode === "edit") {
        const row = pmModal.row;
        const updated = await apiPut<PaymentModeRow>(
          `/api/settings/payment-modes/${row.id}`,
          { name, is_active: row.isActive, sort_order: row.sortOrder },
          token
        );
        setPaymentModes((prev) => prev.map((r) => (r.id === row.id ? updated : r)));
        showSuccess("Payment mode updated.");
      }
      setPmModal(null);
    } catch {
      showError("Could not save payment mode.");
    } finally {
      setPmSaving(false);
    }
  };

  const confirmDeletePm = async (): Promise<void> => {
    if (!pmDelete || !token) {
      return;
    }
    try {
      await apiDelete(`/api/settings/payment-modes/${pmDelete.id}`, token);
      setPaymentModes((prev) => prev.filter((r) => r.id !== pmDelete.id));
      showSuccess("Payment mode deleted.");
      setPmDelete(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === "PAYMENT_MODE_IN_USE") {
        showError(
          "This payment mode cannot be deleted because it has been used in existing receipts. You can disable it instead."
        );
      } else {
        showError("Could not delete payment mode.");
      }
      setPmDelete(null);
    }
  };

  const openChargeModal = (mode: "add" | "edit", row?: AdditionalChargeRow): void => {
    if (mode === "add") {
      setChName("");
      setChType("PERCENTAGE");
      setChValue("");
      setChApply("ALL");
      setChActive(true);
      setChModal({ mode: "add" });
    } else if (row) {
      setChName(row.name);
      setChType(row.chargeType === "FLAT" ? "FLAT" : "PERCENTAGE");
      setChValue(
        row.chargeType === "PERCENTAGE" ? String(row.value / 100) : String(row.value / 100)
      );
      setChApply(row.applyTo);
      setChActive(row.isActive === 1);
      setChModal({ mode: "edit", row });
    }
  };

  const saveChargeModal = async (): Promise<void> => {
    if (!token) {
      return;
    }
    const name = chName.trim();
    const v = Number.parseFloat(chValue);
    if (!name || !Number.isFinite(v) || v <= 0) {
      showError("Enter a valid name and value.");
      return;
    }
    if (chType === "PERCENTAGE" && (v > 100 || v % 0.5 !== 0)) {
      showError("Percentage must be 0–100 in steps of 0.5.");
      return;
    }
    const valueStored = chType === "PERCENTAGE" ? Math.round(v * 100) : Math.round(v * 100);
    if (chType === "PERCENTAGE" && valueStored > 10000) {
      showError("Percentage cannot exceed 100%.");
      return;
    }
    setChSaving(true);
    try {
      if (chModal?.mode === "add") {
        const created = await apiPost<AdditionalChargeRow>(
          "/api/settings/additional-charges",
          {
            name,
            charge_type: chType,
            value: valueStored,
            apply_to: chApply,
            is_active: chActive ? 1 : 0,
          },
          token
        );
        setCharges((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
        showSuccess("Additional charge added.");
      } else if (chModal?.mode === "edit") {
        const updated = await apiPut<AdditionalChargeRow>(
          `/api/settings/additional-charges/${chModal.row.id}`,
          {
            name,
            charge_type: chType,
            value: valueStored,
            apply_to: chApply,
            is_active: chActive ? 1 : 0,
          },
          token
        );
        setCharges((prev) =>
          prev
            .map((r) => (r.id === updated.id ? updated : r))
            .sort((a, b) => a.name.localeCompare(b.name))
        );
        showSuccess("Additional charge updated.");
      }
      setChModal(null);
    } catch {
      showError("Could not save charge.");
    } finally {
      setChSaving(false);
    }
  };

  const toggleChargeActive = async (row: AdditionalChargeRow, active: boolean): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const updated = await apiPut<AdditionalChargeRow>(
        `/api/settings/additional-charges/${row.id}`,
        { is_active: active ? 1 : 0 },
        token
      );
      setCharges((prev) => prev.map((r) => (r.id === row.id ? updated : r)));
    } catch {
      showError("Could not update charge.");
    }
  };

  const confirmDeleteCharge = async (): Promise<void> => {
    if (!chDelete || !token) {
      return;
    }
    try {
      await apiDelete(`/api/settings/additional-charges/${chDelete.id}`, token);
      setCharges((prev) => prev.filter((r) => r.id !== chDelete.id));
      showSuccess("Additional charge deleted.");
      setChDelete(null);
    } catch {
      showError("Could not delete charge.");
      setChDelete(null);
    }
  };

  const paiseToDisplay = (p: number): string => (p / 100).toFixed(2);

  return (
    <SettingsSectionShell
      title="Billing Preferences"
      description="Tax, charges, and invoice behaviour for new receipts only. Existing receipts stay unchanged."
    >
      {loading ? (
        <div className="space-y-4">
          <div className="h-4 w-64 animate-pulse rounded bg-bg-modal" />
          <div className="h-32 w-full animate-pulse rounded bg-bg-modal" />
        </div>
      ) : (
        <div className="mx-auto max-w-3xl space-y-10">
          <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
            <h2 className="text-lg font-medium text-fg-white">GST and Tax</h2>
            <div className="mt-4 space-y-4">
              <TextInput
                id="gstin"
                label="GST Number (GSTIN)"
                value={gstin}
                onChange={(e) => setGstin(e.target.value.toUpperCase())}
                error={
                  gstin.trim() && !gstinValid
                    ? "Invalid GST format. Please enter a valid GSTIN (e.g. 29ABCDE1234F1Z5)."
                    : undefined
                }
                helperText="Your registered GST identification number. Printed on all invoices."
              />
              {gstin.trim() && gstinValid ? (
                <p className="text-sm text-fg-green">GSTIN format is valid.</p>
              ) : null}

              <TextInput
                id="fssai"
                label="FSSAI License Number"
                value={fssai}
                onChange={(e) => setFssai(e.target.value.replace(/\D/g, "").slice(0, 14))}
                error={fssai.trim() && !fssaiValid ? "FSSAI must be exactly 14 digits." : undefined}
                helperText="Your FSSAI food safety license number. Printed on all invoices when entered."
              />
              {fssai.trim() && fssaiValid ? (
                <p className="text-sm text-fg-green">FSSAI format is valid.</p>
              ) : null}

              <div className="min-w-[140px] max-w-md">
                <NumberInput
                  id="gst-rate"
                  label="GST Rate"
                  min={0}
                  max={18}
                  step={0.5}
                  allowDecimal
                  value={gstRateDisplay}
                  onChange={(e) => setGstRateDisplay(e.target.value)}
                  helperText="Applies to all items marked as taxable. Maximum allowed rate is 18%."
                  trailingAddon="%"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-fg-white">Tax Display Mode</Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <label
                    className={cn(
                      "flex flex-1 cursor-pointer rounded-lg border p-3",
                      taxMode === "EXCLUSIVE" ? "border-accent bg-bg-modal/40" : "border-bg-modal"
                    )}
                  >
                    <input
                      type="radio"
                      className="mt-1 mr-2 accent-accent"
                      checked={taxMode === "EXCLUSIVE"}
                      onChange={() => setTaxMode("EXCLUSIVE")}
                    />
                    <span>
                      <span className="font-medium text-fg-white">Exclusive</span>
                      <span className="mt-1 block text-sm text-fg-muted">
                        Tax is shown as a separate line on the invoice. Prices displayed to customers do not include tax.
                      </span>
                    </span>
                  </label>
                  <label
                    className={cn(
                      "flex flex-1 cursor-pointer rounded-lg border p-3",
                      taxMode === "INCLUSIVE" ? "border-accent bg-bg-modal/40" : "border-bg-modal"
                    )}
                  >
                    <input
                      type="radio"
                      className="mt-1 mr-2 accent-accent"
                      checked={taxMode === "INCLUSIVE"}
                      onChange={() => setTaxMode("INCLUSIVE")}
                    />
                    <span>
                      <span className="font-medium text-fg-white">Inclusive</span>
                      <span className="mt-1 block text-sm text-fg-muted">
                        Tax is included in the displayed price. No separate tax line shown on the invoice.
                      </span>
                    </span>
                  </label>
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-fg-white">Tax Calculation Mode</Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <label
                    className={cn(
                      "flex flex-1 cursor-pointer rounded-lg border p-3",
                      taxCalcMode === "ON_DISCOUNTED" ? "border-accent bg-bg-modal/40" : "border-bg-modal"
                    )}
                  >
                    <input
                      type="radio"
                      className="mt-1 mr-2 accent-accent"
                      checked={taxCalcMode === "ON_DISCOUNTED"}
                      onChange={() => setTaxCalcMode("ON_DISCOUNTED")}
                    />
                    <span>
                      <span className="font-medium text-fg-white">Tax on Discounted Total (default)</span>
                      <span className="mt-1 block text-sm text-fg-muted">
                        Discount is applied first. Tax is then calculated on the reduced amount.
                      </span>
                    </span>
                  </label>
                  <label
                    className={cn(
                      "flex flex-1 cursor-pointer rounded-lg border p-3",
                      taxCalcMode === "ON_ORIGINAL" ? "border-accent bg-bg-modal/40" : "border-bg-modal"
                    )}
                  >
                    <input
                      type="radio"
                      className="mt-1 mr-2 accent-accent"
                      onChange={() => setTaxCalcMode("ON_ORIGINAL")}
                      checked={taxCalcMode === "ON_ORIGINAL"}
                    />
                    <span>
                      <span className="font-medium text-fg-white">Tax on Subtotal</span>
                      <span className="mt-1 block text-sm text-fg-muted">
                        Tax is calculated on the full amount before any discount is applied.
                      </span>
                    </span>
                  </label>
                </div>
              </div>

              <div className="rounded-lg border border-bg-modal bg-bg-page/50 p-4 text-sm text-fg-muted">
                <p className="font-medium text-fg-white">Example (subtotal {currencySymbol}500, discount {currencySymbol}50, GST {gstRateOk ? `${gstRateNum}%` : "—"})</p>
                {taxExample.discounted && taxExample.original ? (
                  <ul className="mt-2 space-y-2">
                    <li>
                      <span className="text-fg-white">Tax on discounted total:</span> taxable{" "}
                      {currencySymbol}
                      {paiseToDisplay(taxExample.discounted.base)}, GST {currencySymbol}
                      {paiseToDisplay(taxExample.discounted.tax)}, total {currencySymbol}
                      {paiseToDisplay(taxExample.discounted.total)}
                    </li>
                    <li>
                      <span className="text-fg-white">Tax on subtotal:</span> GST on {currencySymbol}
                      {paiseToDisplay(taxExample.original.base)} → {currencySymbol}
                      {paiseToDisplay(taxExample.original.tax)}; after discount, total {currencySymbol}
                      {paiseToDisplay(taxExample.original.total)}
                    </li>
                  </ul>
                ) : (
                  <p className="mt-2">Enter a valid GST rate to see the comparison.</p>
                )}
              </div>

              <Button
                type="button"
                className="bg-accent hover:brightness-110"
                disabled={!gstinValid || !fssaiValid || !gstRateOk || gstSaving}
                onClick={() => setGstAwareOpen(true)}
              >
                Save
              </Button>
            </div>
          </section>

          <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
            <h2 className="text-lg font-medium text-fg-white">Payment Modes</h2>
            <p className="mt-1 text-sm text-fg-muted">Drag to reorder. Order is used on the billing screen.</p>
            <ul className="mt-4 space-y-2">
              {paymentModes.map((row) => (
                <li
                  key={row.id}
                  draggable
                  onDragStart={() => setDragId(row.id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => onPmDrop(row.id)}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-bg-modal bg-bg-page/40 px-3 py-2"
                >
                  <button
                    type="button"
                    className="cursor-grab text-fg-muted hover:text-fg-white"
                    aria-label="Drag to reorder"
                  >
                    <GripVertical className="h-5 w-5" />
                  </button>
                  <span className="min-w-[120px] flex-1 font-medium text-fg-white">{row.name}</span>
                  <ToggleSwitch
                    id={`pm-active-${row.id}`}
                    label="Active"
                    checked={row.isActive === 1}
                    onCheckedChange={(c) => void updatePmActive(row, c)}
                  />
                  <Button type="button" variant="secondary" size="sm" onClick={() => setPmModal({ mode: "edit", row })}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => setPmDelete(row)}>
                    <Trash2 className="h-4 w-4 text-fg-red" />
                  </Button>
                </li>
              ))}
            </ul>
            <Button type="button" className="mt-4" variant="secondary" onClick={() => { setPmName(""); setPmModal({ mode: "add" }); }}>
              <Plus className="mr-2 h-4 w-4" />
              Add Payment Mode
            </Button>
          </section>

          <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
            <h2 className="text-lg font-medium text-fg-white">Additional Charges</h2>
            <ul className="mt-4 space-y-2">
              {charges.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-bg-modal bg-bg-page/40 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-fg-white">{row.name}</p>
                    <p className="text-xs text-fg-muted">
                      {row.chargeType === "PERCENTAGE"
                        ? `${row.value / 100}% of subtotal`
                        : `Flat ${currencySymbol}${(row.value / 100).toFixed(2)}`}{" "}
                      · {APPLY_LABELS[row.applyTo] ?? row.applyTo}
                    </p>
                  </div>
                  <ToggleSwitch
                    id={`ch-active-${row.id}`}
                    label="Active"
                    checked={row.isActive === 1}
                    onCheckedChange={(c) => void toggleChargeActive(row, c)}
                  />
                  <Button type="button" variant="secondary" size="sm" onClick={() => openChargeModal("edit", row)}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => setChDelete(row)}>
                    <Trash2 className="h-4 w-4 text-fg-red" />
                  </Button>
                </li>
              ))}
            </ul>
            <Button type="button" className="mt-4" variant="secondary" onClick={() => openChargeModal("add")}>
              <Plus className="mr-2 h-4 w-4" />
              Add Charge
            </Button>
          </section>

          <DiscountsCouponsPreferences />

          <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
            <h2 className="text-lg font-medium text-fg-white">Invoice Settings</h2>
            <p className="mt-2 font-mono text-sm text-fg-muted">INV-YYYY-MM-DD-XXXXX</p>
            <p className="mt-1 text-sm text-fg-muted">
              Invoice numbers are auto-generated and reset daily. This format is fixed and cannot be changed.
            </p>
          </section>
        </div>
      )}

      <ChangeAwarenessModal
        open={gstAwareOpen}
        title="Update Billing Configuration"
        description="These changes will apply only to future invoices. All existing receipts are immutable and will not be affected."
        confirmDisabled={gstSaving}
        onCancel={() => setGstAwareOpen(false)}
        onConfirm={() => void runGstSave()}
      />

      <Dialog.Root
        open={pmModal !== null}
        onOpenChange={(o) => {
          if (!o) {
            setPmModal(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">
              {pmModal?.mode === "edit" ? "Edit Payment Mode" : "Add Payment Mode"}
            </Dialog.Title>
            <div className="mt-4">
              <TextInput id="pm-name" label="Name" value={pmName} onChange={(e) => setPmName(e.target.value)} />
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setPmModal(null)}>
                Cancel
              </Button>
              <Button type="button" className="flex-1" disabled={pmSaving} onClick={() => void savePaymentModeModal()}>
                Save
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={chModal !== null}
        onOpenChange={(o) => {
          if (!o) {
            setChModal(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">
              {chModal?.mode === "edit" ? "Edit Additional Charge" : "Add Additional Charge"}
            </Dialog.Title>
            <div className="mt-4 space-y-4">
              <TextInput id="ch-name" label="Charge Name" value={chName} onChange={(e) => setChName(e.target.value)} />
              <div className="space-y-1.5">
                <Label className="text-fg-white">Charge Type</Label>
                <select
                  className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
                  value={chType}
                  onChange={(e) => setChType(e.target.value === "FLAT" ? "FLAT" : "PERCENTAGE")}
                >
                  <option value="PERCENTAGE">Percentage</option>
                  <option value="FLAT">Flat Amount</option>
                </select>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1">
                  <NumberInput
                    id="ch-val"
                    label="Value"
                    allowDecimal
                    min={0}
                    max={chType === "PERCENTAGE" ? 100 : undefined}
                    step={chType === "PERCENTAGE" ? 0.5 : 1}
                    value={chValue}
                    onChange={(e) => setChValue(e.target.value)}
                    leadingAddon={chType === "FLAT" ? currencySymbol : undefined}
                  />
                </div>
                {chType === "PERCENTAGE" ? <span className="pb-2 text-lg text-fg-muted">%</span> : null}
              </div>
              <div className="space-y-1.5">
                <Label className="text-fg-white">Applies To</Label>
                <select
                  className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
                  value={chApply}
                  onChange={(e) => setChApply(e.target.value)}
                >
                  {Object.entries(APPLY_LABELS).map(([k, lab]) => (
                    <option key={k} value={k}>
                      {lab}
                    </option>
                  ))}
                </select>
              </div>
              <ToggleSwitch id="ch-act" label="Active" checked={chActive} onCheckedChange={setChActive} />
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setChModal(null)}>
                Cancel
              </Button>
              <Button type="button" className="flex-1" disabled={chSaving} onClick={() => void saveChargeModal()}>
                Save
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmationModal
        open={pmDelete !== null}
        title="Delete Payment Mode"
        description="This payment mode will be removed. You cannot undo this if no receipts reference it."
        destructive
        onCancel={() => setPmDelete(null)}
        onConfirm={() => void confirmDeletePm()}
      />

      <ConfirmationModal
        open={chDelete !== null}
        title="Delete Additional Charge"
        description="This charge will be permanently removed."
        destructive
        onCancel={() => setChDelete(null)}
        onConfirm={() => void confirmDeleteCharge()}
      />
    </SettingsSectionShell>
  );
};
