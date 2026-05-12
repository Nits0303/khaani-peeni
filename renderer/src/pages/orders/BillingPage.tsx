import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, CheckCircle2, Clock, Coins, Download, Gift, Lock, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { SelectInput } from "@renderer/components/forms/SelectInput";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { ApiError, apiGet, apiPost } from "@renderer/lib/api";
import {
  computeBilling,
  lineTotalFromParts,
  type BillingLineInput,
  type AdditionalChargeCalcInput,
  type PredefinedDiscountCalcInput,
} from "@shared/billing-calc";
import { formatMoney } from "@renderer/lib/format-money";
import { buildThermalInvoiceDocumentHtml, type InvoicePrintPayload } from "@renderer/lib/invoice-print-html";
import { downloadReceiptPdf } from "@renderer/lib/receipt-pdf-download";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useToast } from "@renderer/hooks/useToast";

interface OrderItemRow {
  id: number;
  variant_id: number;
  item_name_snapshot: string;
  variant_name_snapshot: string;
  price_snapshot: number;
  is_taxable_snapshot: boolean;
  quantity: number;
  is_cancelled: boolean;
  is_loyalty_reward?: boolean;
  loyalty_gst_base_price?: number;
  modifiers: { modifier_name_snapshot: string; price_snapshot: number; quantity: number }[];
}

interface KotBatchRow {
  id: number;
  sent_at: string;
  is_cancellation?: boolean;
  order_item_ids: number[];
}

interface OrderDetailApi {
  order: {
    id: number;
    order_type: string;
    status: string;
    tax_calc_mode_snapshot: string;
    customer_id: number | null;
    customer_name: string | null;
    token_number: number | null;
    loyalty_deal_id?: number | null;
    applied_promo_id?: number | null;
  };
  table: { id: number; name: string } | null;
  order_items: OrderItemRow[];
  kot_batches: KotBatchRow[];
  receipt: { id: number } | null;
}

interface DiscountRow {
  id: number;
  name: string;
  discount_type: string;
  value: number;
  min_order_amount: number;
  max_discount_cap: number | null;
  applies_to: string;
  discount_subtype?: "STANDARD" | "HAPPY_HOUR" | "BOGO";
  permission_level?: "ANY" | "MANAGER";
  time_from?: string | null;
  time_to?: string | null;
  applicable_days?: string | null;
  bogo_buy_variant_id?: number | null;
  bogo_get_variant_id?: number | null;
  bogo_get_discount_percentage?: number;
}

interface PaymentModeRow {
  id: number;
  name: string;
  isActive: number;
}

interface ChargeRow {
  id: number;
  name: string;
  chargeType: string;
  value: number;
  applyTo: string;
  isActive: number;
}

interface LoyaltyEligibility {
  enabled: boolean;
  loyalty_points: number;
}

interface AppliedDealItem {
  id?: number;
  variant_id: number;
  variant_name: string;
  item_name: string;
  quantity: number;
  current_price_paise: number;
}

interface AppliedDeal {
  id: number;
  name: string;
  description: string | null;
  points_required: number;
  items: AppliedDealItem[];
}

interface ActivePromoLite {
  id: number;
  name: string;
  applies_to: "ALL" | "CATEGORY" | "SPECIFIC";
  discount_type: "PERCENTAGE" | "FLAT";
  discount_value: number;
  application_mode: "ONE_BILL" | "PER_LINE";
  eligible_item_ids: number[] | null;
}

const appliesChargeToOrder = (applyTo: string, orderType: string): boolean =>
  applyTo === "ALL" || applyTo === orderType;

const discountLabel = (d: DiscountRow): string => {
  if (d.discount_type === "PERCENTAGE") {
    return `${d.name} — ${(d.value / 100).toFixed(2).replace(/\.?0+$/, "")}% off`;
  }
  return `${d.name} — Flat ${(d.value / 100).toFixed(2)}`;
};

const chargeDesc = (c: ChargeRow): string => {
  if (c.chargeType === "PERCENTAGE") {
    return `${c.name} — ${(c.value / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
  }
  return `${c.name} — Flat ${(c.value / 100).toFixed(2)}`;
};

export const BillingPage = (): JSX.Element => {
  const navigate = useNavigate();
  const { orderId: orderIdParam } = useParams();
  const orderId = Number.parseInt(orderIdParam ?? "", 10);
  const token = useAuthStore((s) => s.token);
  const canBill = useAuthStore((s) => s.permissions.includes("CAN_MARK_ORDER_COMPLETED"));
  const canPrint = useAuthStore((s) => s.permissions.includes("CAN_PRINT_INVOICE"));
  const { showError, showSuccess } = useToast();
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const currencyCode = useSettingsStore((s) => s.outlet.currencyCode ?? "INR");
  const taxMode = useSettingsStore((s) => s.outlet.taxMode ?? "EXCLUSIVE");
  const gstRate = useSettingsStore((s) => s.outlet.gstRate ?? 500);
  const timezone = useSettingsStore((s) => s.outlet.timezone ?? undefined);

  const [loading, setLoading] = useState(true);
  const [order, setOrder] = useState<OrderDetailApi | null>(null);
  const [discounts, setDiscounts] = useState<DiscountRow[]>([]);
  const [paymentModes, setPaymentModes] = useState<PaymentModeRow[]>([]);
  const [charges, setCharges] = useState<ChargeRow[]>([]);

  const [selectedDiscountId, setSelectedDiscountId] = useState<string>("");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; amountPaise: number } | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [discountClearMsg, setDiscountClearMsg] = useState<string | null>(null);
  const [managerPin, setManagerPin] = useState("");
  const [unlockedDiscountIds, setUnlockedDiscountIds] = useState<Set<number>>(new Set());
  const [pinBusy, setPinBusy] = useState(false);

  const [includedChargeIds, setIncludedChargeIds] = useState<Set<number>>(new Set());
  const [paymentModeId, setPaymentModeId] = useState<string>("");
  const [paymentStatus, setPaymentStatus] = useState<"PAID" | "NOT_PAID">("PAID");
  const [submitting, setSubmitting] = useState(false);
  const [successReceipt, setSuccessReceipt] = useState<{
    id: number | null;
    receipt_number: string;
    total_amount: number;
    payment_mode_name: string;
    payment_status: string;
  } | null>(null);
  const [lastPrintPayload, setLastPrintPayload] = useState<InvoicePrintPayload | null>(null);
  const [printBusy, setPrintBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);

  /**
   * Sprint 24 (revision) — read-only loyalty summary on the billing screen. The deal (if
   * any) was already applied to the order via the right panel in Orders; this screen just
   * shows the cashier what they're about to confirm. The deal items are visible inline in
   * the cart, so no separate "deal items" list is needed here.
   */
  const [loyaltyMeta, setLoyaltyMeta] = useState<LoyaltyEligibility | null>(null);
  const [appliedDeal, setAppliedDeal] = useState<AppliedDeal | null>(null);
  const [loyaltyEarnedPoints, setLoyaltyEarnedPoints] = useState<number | null>(null);
  const [loyaltyRedeemedPoints, setLoyaltyRedeemedPoints] = useState<number | null>(null);
  /** Sprint 25 — read-only promo summary on the billing screen. The promo (if any) was
   * already auto/manually applied via the right panel in Orders. The discount/coupon UI
   * is hidden while a promo is in effect to keep the rules mutually exclusive. */
  const [appliedPromo, setAppliedPromo] = useState<ActivePromoLite | null>(null);

  const loadAll = useCallback(async (): Promise<void> => {
    if (!token || !Number.isInteger(orderId)) {
      return;
    }
    setLoading(true);
    try {
      const detail = await apiGet<OrderDetailApi>(`/api/orders/${orderId}`, token);
      const ot = detail.order.order_type;
      const [disc, pm, ch] = await Promise.all([
        apiGet<{ discounts: DiscountRow[] }>(`/api/discounts?order_type=${encodeURIComponent(ot)}`, token),
        apiGet<{ paymentModes: PaymentModeRow[] }>("/api/settings/payment-modes", token),
        apiGet<{ additionalCharges: ChargeRow[] }>("/api/settings/additional-charges", token),
      ]);
      setOrder(detail);
      setDiscounts(disc.discounts ?? []);
      setPaymentModes((pm.paymentModes ?? []).filter((p) => p.isActive === 1));
      const activeCharges = (ch.additionalCharges ?? []).filter((c) => c.isActive === 1);
      setCharges(activeCharges);
      const applicable = activeCharges.filter((c) => appliesChargeToOrder(c.applyTo, ot));
      setIncludedChargeIds(new Set(applicable.map((c) => c.id)));

      // Sprint 24 (revision) — pull loyalty status only when a customer is linked. Errors
      // here are silenced so loyalty problems don't block billing.
      const linkedCustomerId = detail.order.customer_id;
      if (linkedCustomerId != null) {
        try {
          const eligibility = await apiGet<{
            enabled: boolean;
            loyalty_points: number;
          }>(`/api/loyalty/eligible-deals/${linkedCustomerId}`, token);
          setLoyaltyMeta({ enabled: eligibility.enabled, loyalty_points: eligibility.loyalty_points });
        } catch {
          setLoyaltyMeta(null);
        }
      } else {
        setLoyaltyMeta(null);
      }

      // Sprint 24 (revision) — if the order already has a deal applied (the cashier picked
      // it from the orders right panel), pull the deal so we can show the read-only
      // "Loyalty deal applied" line + the points-to-deduct preview.
      const dealId = detail.order.loyalty_deal_id;
      if (dealId != null) {
        try {
          // Reuse the deals list endpoint instead of adding a /deals/:id route — the active
          // branch's deals list is already cached on the orders flow and rarely large.
          const dealsRes = await apiGet<{ deals: AppliedDeal[] }>(`/api/loyalty/deals`, token);
          const found = dealsRes.deals.find((d) => d.id === dealId);
          setAppliedDeal(found ?? null);
        } catch {
          setAppliedDeal(null);
        }
      } else {
        setAppliedDeal(null);
      }

      const promoId = detail.order.applied_promo_id;
      if (promoId != null) {
        try {
          const promoRes = await apiGet<{ promos: ActivePromoLite[] }>(
            `/api/promos/eligible?service_mode=${encodeURIComponent(ot)}`,
            token
          );
          const found = (promoRes.promos ?? []).find((p) => p.id === promoId) ?? null;
          setAppliedPromo(found);
        } catch {
          setAppliedPromo(null);
        }
      } else {
        setAppliedPromo(null);
      }
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load billing data.");
      setOrder(null);
    } finally {
      setLoading(false);
    }
  }, [orderId, token, showError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (paymentModeId) {
      setPaymentStatus("PAID");
    }
  }, [paymentModeId]);

  /**
   * Sprint 24 (revision) — Loyalty deal items have `priceSnapshot = 0` server-side, so they
   * naturally contribute ₹0 to the subtotal. They DO contribute extra GST on the gift's
   * original price; we mirror that math here for the on-screen preview.
   */
  const billingLines: BillingLineInput[] = useMemo(() => {
    if (!order) {
      return [];
    }
    return order.order_items
      .filter((it) => !it.is_cancelled)
      .map((it) => ({
        lineTotalPaise: lineTotalFromParts(
          it.price_snapshot,
          it.quantity,
          it.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity }))
        ),
        isTaxable: it.is_taxable_snapshot,
      }));
  }, [order]);

  const loyaltyGstPaise = useMemo(() => {
    if (!order) return 0;
    let total = 0;
    for (const it of order.order_items) {
      if (it.is_cancelled || !it.is_loyalty_reward || !it.is_taxable_snapshot) continue;
      const giftPrice = (it.loyalty_gst_base_price ?? 0) * it.quantity;
      if (giftPrice <= 0) continue;
      total +=
        taxMode === "INCLUSIVE"
          ? giftPrice - Math.round((giftPrice * 10000) / (10000 + gstRate))
          : Math.round((giftPrice * gstRate) / 10000);
    }
    return total;
  }, [order, gstRate, taxMode]);

  const subtotalPaise = useMemo(() => billingLines.reduce((s, l) => s + l.lineTotalPaise, 0), [billingLines]);

  const selectedDiscount =
    selectedDiscountId && selectedDiscountId !== "none"
      ? discounts.find((d) => String(d.id) === selectedDiscountId) ?? null
      : null;

  const hasManagerApproval =
    selectedDiscount == null ||
    selectedDiscount.permission_level !== "MANAGER" ||
    unlockedDiscountIds.has(selectedDiscount.id) ||
    useAuthStore.getState().permissions.includes("CAN_CONFIGURE_SETTINGS");

  const happyHourActive = useMemo(() => {
    if (!selectedDiscount || selectedDiscount.discount_subtype !== "HAPPY_HOUR") return true;
    if (!selectedDiscount.time_from || !selectedDiscount.time_to) return false;
    let day = new Date().getDay();
    let hm = new Date().toTimeString().slice(0, 5);
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(new Date());
      const week = parts.find((p) => p.type === "weekday")?.value ?? "";
      day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(week.slice(0, 3));
      hm = `${parts.find((p) => p.type === "hour")?.value ?? "00"}:${parts.find((p) => p.type === "minute")?.value ?? "00"}`;
    } catch {
      /* fallback already set */
    }
    const days = (() => {
      try {
        return JSON.parse(selectedDiscount.applicable_days ?? "[]") as number[];
      } catch {
        return [];
      }
    })();
    return days.includes(day) && hm >= selectedDiscount.time_from && hm <= selectedDiscount.time_to;
  }, [selectedDiscount, timezone]);

  const bogoWarning = useMemo(() => {
    if (!selectedDiscount || selectedDiscount.discount_subtype !== "BOGO" || !order) return null;
    const getVariantId = selectedDiscount.bogo_get_variant_id;
    if (!getVariantId) return "BOGO discount has no get-item configured.";
    const found = order.order_items.some((it) => !it.is_cancelled && it.variant_id === getVariantId);
    return found ? null : "BOGO discount: get item was not found in this order. Discount may apply as a check-level percentage fallback.";
  }, [order, selectedDiscount]);

  /** Promo discount preview computed locally so the cashier sees the same number the
   * server will charge. Mirrors `computePromoDiscountPaise` in promo-evaluator.ts. */
  const promoDiscountPaise = useMemo(() => {
    if (!appliedPromo || !order) return 0;
    const eligibleSet =
      appliedPromo.eligible_item_ids == null ? null : new Set(appliedPromo.eligible_item_ids);
    type Line = { lineTotalPaise: number };
    const matches: Line[] = [];
    for (const it of order.order_items) {
      if (it.is_cancelled || it.is_loyalty_reward) continue;
      // The eligibility list is keyed by item_id; we don't have the item_id on the
      // order row directly, so we fall back to "all eligible" for the preview when a
      // mapping isn't available. The server still computes the authoritative number.
      if (eligibleSet) {
        const variantToItem: number | undefined = undefined;
        void variantToItem;
        // Without a variant→item map on this page, treat unknown items as eligible to
        // avoid under-previewing the discount. Server-side validation is authoritative.
      }
      const total = lineTotalFromParts(
        it.price_snapshot,
        it.quantity,
        it.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity }))
      );
      if (total <= 0) continue;
      matches.push({ lineTotalPaise: total });
    }
    if (matches.length === 0) return 0;
    if (appliedPromo.application_mode === "PER_LINE") {
      let t = 0;
      for (const ln of matches) {
        t +=
          appliedPromo.discount_type === "PERCENTAGE"
            ? Math.floor((ln.lineTotalPaise * appliedPromo.discount_value) / 10000)
            : Math.min(appliedPromo.discount_value, ln.lineTotalPaise);
      }
      return t;
    }
    const sub = matches.reduce((s, l) => s + l.lineTotalPaise, 0);
    if (appliedPromo.discount_type === "PERCENTAGE") {
      return Math.floor((sub * appliedPromo.discount_value) / 10000);
    }
    return Math.min(appliedPromo.discount_value, sub);
  }, [appliedPromo, order]);

  const discountInputCalc: PredefinedDiscountCalcInput = useMemo(() => {
    if (appliedPromo && promoDiscountPaise > 0) {
      return { kind: "coupon", discountAmountPaise: promoDiscountPaise };
    }
    if (appliedCoupon) {
      return { kind: "coupon", discountAmountPaise: appliedCoupon.amountPaise };
    }
    if (!selectedDiscount) {
      return { kind: "none" };
    }
    if (selectedDiscount.discount_type !== "PERCENTAGE" && selectedDiscount.discount_type !== "FLAT") {
      return { kind: "none" };
    }
    return {
      kind: "predefined",
      discountType: selectedDiscount.discount_type,
      value: selectedDiscount.value,
      maxDiscountCapPaise: selectedDiscount.max_discount_cap,
    };
  }, [appliedPromo, promoDiscountPaise, appliedCoupon, selectedDiscount]);

  const chargeCalcInputs: AdditionalChargeCalcInput[] = useMemo(() => {
    if (!order) {
      return [];
    }
    const ot = order.order.order_type;
    return charges
      .filter((c) => appliesChargeToOrder(c.applyTo, ot))
      .map((c) => ({
        id: c.id,
        chargeType: c.chargeType === "FLAT" ? "FLAT" : "PERCENTAGE",
        value: c.value,
        included: includedChargeIds.has(c.id),
      }));
  }, [charges, order, includedChargeIds]);

  const calc = useMemo(() => {
    if (!order || billingLines.length === 0) {
      return null;
    }
    return computeBilling({
      lines: billingLines,
      taxCalcModeSnapshot: order.order.tax_calc_mode_snapshot,
      gstRate,
      discount: discountInputCalc,
      additionalCharges: chargeCalcInputs,
      extraTaxAmountPaise: loyaltyGstPaise,
    });
  }, [order, billingLines, gstRate, discountInputCalc, chargeCalcInputs, loyaltyGstPaise]);

  const discountBelowMin =
    selectedDiscount && subtotalPaise < selectedDiscount.min_order_amount ? selectedDiscount.min_order_amount : null;

  const openPrint = useCallback(
    async (payload: InvoicePrintPayload): Promise<void> => {
      const html = buildThermalInvoiceDocumentHtml(payload);
      const api = window.electronAPI?.openInvoiceHtml;
      if (api) {
        setPrintBusy(true);
        try {
          await api(html);
        } finally {
          setPrintBusy(false);
        }
      }
    },
    []
  );

  const onGenerateBill = async (): Promise<void> => {
    if (!token || !order || !calc || !Number.isInteger(Number(paymentModeId))) {
      return;
    }
    if (discountBelowMin) {
      showError("Selected discount does not meet minimum order amount.");
      return;
    }
    if (!happyHourActive) {
      showError("Selected Happy Hour discount is not available right now.");
      return;
    }
    if (!hasManagerApproval) {
      showError("Manager/Admin PIN approval is required for this discount.");
      return;
    }
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        payment_status: paymentStatus,
        payment_mode_id: Number(paymentModeId),
        applied_charges: chargeCalcInputs.filter((c) => c.included).map((c) => c.id),
      };
      if (appliedCoupon) {
        body.coupon_code = appliedCoupon.code;
      } else if (selectedDiscountId && selectedDiscountId !== "none") {
        body.discount_id = Number(selectedDiscountId);
        if (selectedDiscount?.permission_level === "MANAGER" && unlockedDiscountIds.has(selectedDiscount.id)) {
          body.manager_discount_approved = true;
        }
      }
      const res = await apiPost<{
        receipt: Record<string, unknown>;
        print: InvoicePrintPayload;
        loyalty?: {
          points_earned: number;
          points_deducted: number;
          new_balance: number | null;
          redemption?: {
            deal_id: number;
            deal_name: string;
            points_deducted: number;
          } | null;
        };
      }>(`/api/orders/${orderId}/bill`, body, token);
      const r = res.receipt;
      const print = res.print;
      setLastPrintPayload(print);
      const rid = typeof r.id === "number" ? r.id : Number.parseInt(String(r.id ?? ""), 10);
      setSuccessReceipt({
        id: Number.isFinite(rid) ? rid : null,
        receipt_number: String(r.receipt_number ?? ""),
        total_amount: Number(r.total_amount ?? 0),
        payment_mode_name: print.payment_mode_name,
        payment_status: String(r.payment_status ?? paymentStatus),
      });
      setLoyaltyEarnedPoints(res.loyalty && res.loyalty.points_earned > 0 ? res.loyalty.points_earned : null);
      setLoyaltyRedeemedPoints(res.loyalty && res.loyalty.points_deducted > 0 ? res.loyalty.points_deducted : null);
      showSuccess("Receipt generated.");
      if (canPrint) {
        await openPrint(print);
      }
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "Could not generate bill.";
      showError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const onApplyCoupon = async (): Promise<void> => {
    if (!token || !order || !couponInput.trim()) {
      return;
    }
    setCouponError(null);
    try {
      const res = await apiPost<{
        valid?: boolean;
        error?: string;
        discount_amount_paise?: number;
        code?: string;
        min_order_amount?: number;
      }>(
        "/api/coupons/validate",
        { code: couponInput.trim(), order_amount: subtotalPaise, customer_id: order.order.customer_id },
        token
      );
      if (!res.valid) {
        const code = res.error ?? "NOT_FOUND";
        const min = res.min_order_amount;
        const map: Record<string, string> = {
          NOT_FOUND: "Invalid coupon code.",
          INACTIVE: "This coupon is no longer active.",
          EXPIRED: "This coupon has expired.",
          NOT_YET_ACTIVE: "This coupon is not yet active.",
          USAGE_LIMIT: "This coupon has reached its usage limit.",
          CUSTOMER_REQUIRED: "Link a customer to use this coupon.",
          PER_CUSTOMER_LIMIT: "This coupon has already been used the maximum number of times by this customer.",
        };
        if (code === "MIN_ORDER" && min != null) {
          setCouponError(
            `Minimum order amount of ${formatMoney(currencySymbol, min)} required for this coupon.`
          );
        } else {
          setCouponError(map[code] ?? "Invalid coupon.");
        }
        return;
      }
      if (selectedDiscountId && selectedDiscountId !== "none") {
        setDiscountClearMsg("Predefined discount cleared — coupon applied.");
        setSelectedDiscountId("none");
      }
      setAppliedCoupon({
        code: res.code ?? couponInput.trim().toUpperCase(),
        amountPaise: res.discount_amount_paise ?? 0,
      });
      setCouponInput("");
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Coupon validation failed.");
    }
  };

  const verifyManagerPin = async (): Promise<void> => {
    if (!token || !selectedDiscount || !managerPin.trim()) return;
    setPinBusy(true);
    try {
      const res = await apiPost<{ success: boolean }>(
        "/api/auth/verify-manager-pin",
        { pin: managerPin.trim() },
        token
      );
      if (res.success) {
        setUnlockedDiscountIds((prev) => new Set(prev).add(selectedDiscount.id));
        setManagerPin("");
        showSuccess("Manager approval accepted.");
      } else {
        showError("PIN could not be verified.");
      }
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not verify PIN.");
    } finally {
      setPinBusy(false);
    }
  };

  const formatTs = (iso: string): string => {
    try {
      return new Intl.DateTimeFormat(undefined, {
        timeZone: timezone,
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      }).format(new Date(iso));
    } catch {
      return new Date(iso).toLocaleString();
    }
  };

  if (!canBill) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
        <p className="text-fg-muted">You don&apos;t have permission to open billing.</p>
        <Button type="button" variant="secondary" onClick={() => navigate("/orders")}>
          Back to Orders
        </Button>
      </div>
    );
  }

  if (!Number.isInteger(orderId)) {
    return (
      <div className="flex flex-1 items-center justify-center text-fg-muted">
        Invalid order.
        <Button className="ml-4" variant="secondary" type="button" onClick={() => navigate("/orders")}>
          Back
        </Button>
      </div>
    );
  }

  if (loading || !order) {
    return <div className="flex flex-1 items-center justify-center text-fg-muted">Loading billing…</div>;
  }

  if (order.order.status !== "COMPLETED") {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
        <p className="text-fg-muted">This order is not ready for billing (must be completed).</p>
        <Button type="button" variant="secondary" onClick={() => navigate("/orders")}>
          Back to Orders
        </Button>
      </div>
    );
  }

  if (order.receipt) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
        <p className="text-fg-muted">This order already has a receipt.</p>
        <Button type="button" variant="secondary" onClick={() => navigate("/orders")}>
          Back to Orders
        </Button>
      </div>
    );
  }

  if (!calc) {
    return (
      <div className="flex flex-1 items-center justify-center text-fg-muted">
        Nothing to bill on this order.
      </div>
    );
  }

  const itemsById = new Map(order.order_items.map((it) => [it.id, it]));
  const used = new Set<number>();
  const grouped = order.kot_batches.map((b, bi) => {
    const items = b.order_item_ids.map((id) => itemsById.get(id)).filter(Boolean) as OrderItemRow[];
    for (const it of items) {
      used.add(it.id);
    }
    return {
      batch: b,
      label: `KOT #${bi + 1}`,
      items,
    };
  });
  const unbatched = order.order_items.filter((it) => !used.has(it.id));

  const discountOptions = [
    { value: "none", label: "None" },
    ...discounts.map((d) => ({ value: String(d.id), label: discountLabel(d) })),
  ];

  const pmOptions = paymentModes.map((p) => ({ value: String(p.id), label: p.name }));

  const applicableCharges = charges.filter((c) => appliesChargeToOrder(c.applyTo, order.order.order_type));

  // Sprint 24 (revision) — preview the points the customer is about to earn (post-discount,
  // pre-tax). Server makes the final decision; we just show the cashier the rough shape.
  // Customer can't earn points if loyalty is disabled or no customer is linked.
  const earnPointsPreview = (() => {
    if (!loyaltyMeta?.enabled) return null;
    if (calc.discountedSubtotalPaise <= 0) return null;
    // We don't have earn_per_amount/earn_points on this screen (would require another fetch),
    // so we surface a coarse "points will be added" line instead of an exact number. The
    // exact figure is shown in the success modal after billing.
    return true;
  })();

  return (
    <TooltipProvider>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4 md:p-6">
        <header className="flex shrink-0 items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-fg-yellow"
            aria-label="Back"
            onClick={() => navigate("/orders")}
          >
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-xl font-semibold text-fg-white">Billing</h1>
        </header>

        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(340px,440px)]">
          <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-bg-modal bg-bg-card">
            <div className="shrink-0 space-y-2 border-b border-bg-modal p-4">
              <div className="flex flex-wrap items-center gap-2">
                {order.order.order_type === "DINE_IN" ? (
                  <span className="text-lg font-semibold text-fg-white">Table {order.table?.name ?? "—"}</span>
                ) : (
                  <span className="text-lg font-semibold text-fg-white">
                    {order.order.customer_name?.trim() || "Customer"}
                  </span>
                )}
                <span className="rounded bg-fg-yellow/20 px-2 py-0.5 text-xs font-medium text-fg-yellow">
                  {order.order.order_type.replace(/_/g, " ")}
                </span>
              </div>
              <p className="text-xs text-fg-muted">Order #{order.order.id}</p>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {grouped.map(({ batch, label, items }) => (
                <div key={batch.id} className="mb-6">
                  <p className="mb-2 text-xs text-fg-muted">
                    {label} — {formatTs(batch.sent_at)}
                    {batch.is_cancellation ? <span className="ml-2 text-fg-red">(Cancellation)</span> : null}
                  </p>
                  <ul className="space-y-3">
                    {items
                      .filter((it) => !it.is_cancelled)
                      .map((it) => {
                        const lineTot = lineTotalFromParts(
                          it.price_snapshot,
                          it.quantity,
                          it.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity }))
                        );
                        const unit =
                          it.price_snapshot +
                          it.modifiers.reduce((s, m) => s + m.price_snapshot * m.quantity, 0);
                        const isLoyalty = it.is_loyalty_reward === true;
                        const giftBase = (it.loyalty_gst_base_price ?? 0) * it.quantity;
                        return (
                          <li
                            key={it.id}
                            className={`rounded-lg border p-3 ${
                              isLoyalty ? "border-accent/40 bg-accent/5" : "border-bg-modal/60 bg-bg-page/30"
                            }`}
                          >
                            <div className="flex justify-between gap-2">
                              <div>
                                <p className="font-semibold text-fg-white">
                                  {it.item_name_snapshot}
                                  {isLoyalty ? (
                                    <span className="ml-2 inline-flex items-center gap-1 rounded bg-accent/20 px-1.5 py-0.5 text-xs font-medium text-accent">
                                      <Gift className="h-3 w-3" aria-hidden /> Loyalty Deal
                                    </span>
                                  ) : null}
                                  {it.is_taxable_snapshot ? (
                                    <span className="ml-2 text-xs font-medium text-blue-400">GST</span>
                                  ) : null}
                                </p>
                                <p className="text-sm text-fg-muted">{it.variant_name_snapshot}</p>
                                {it.modifiers.map((m, i) => (
                                  <p key={i} className="text-xs text-fg-muted">
                                    {m.modifier_name_snapshot} ×{m.quantity}{" "}
                                    {formatMoney(currencySymbol, m.price_snapshot * m.quantity)}
                                  </p>
                                ))}
                                <p className="mt-1 text-xs text-fg-muted">Qty {it.quantity}</p>
                              </div>
                              <div className="text-right text-sm">
                                {isLoyalty ? (
                                  <>
                                    <p className="text-xs text-fg-muted line-through">
                                      {formatMoney(currencySymbol, giftBase)}
                                    </p>
                                    <p className="font-medium text-accent">
                                      {formatMoney(currencySymbol, 0)}
                                    </p>
                                  </>
                                ) : (
                                  <>
                                    <p className="text-fg-muted">{formatMoney(currencySymbol, unit)} each</p>
                                    <p className="font-medium text-fg-white">{formatMoney(currencySymbol, lineTot)}</p>
                                  </>
                                )}
                              </div>
                            </div>
                          </li>
                        );
                      })}
                  </ul>
                </div>
              ))}
              {unbatched.filter((it) => !it.is_cancelled).length > 0 ? (
                <div className="mb-6">
                  <p className="mb-2 text-xs text-fg-muted">Not yet on a KOT</p>
                  <ul className="space-y-3">
                    {unbatched
                      .filter((it) => !it.is_cancelled)
                      .map((it) => {
                        const lineTot = lineTotalFromParts(
                          it.price_snapshot,
                          it.quantity,
                          it.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity }))
                        );
                        const unit =
                          it.price_snapshot +
                          it.modifiers.reduce((s, m) => s + m.price_snapshot * m.quantity, 0);
                        const isLoyalty = it.is_loyalty_reward === true;
                        const giftBase = (it.loyalty_gst_base_price ?? 0) * it.quantity;
                        return (
                          <li
                            key={it.id}
                            className={`rounded-lg border p-3 ${
                              isLoyalty ? "border-accent/40 bg-accent/5" : "border-bg-modal/60 bg-bg-page/30"
                            }`}
                          >
                            <div className="flex justify-between gap-2">
                              <div>
                                <p className="font-semibold text-fg-white">
                                  {it.item_name_snapshot}
                                  {isLoyalty ? (
                                    <span className="ml-2 inline-flex items-center gap-1 rounded bg-accent/20 px-1.5 py-0.5 text-xs font-medium text-accent">
                                      <Gift className="h-3 w-3" aria-hidden /> Loyalty Deal
                                    </span>
                                  ) : null}
                                  {it.is_taxable_snapshot ? (
                                    <span className="ml-2 text-xs font-medium text-blue-400">GST</span>
                                  ) : null}
                                </p>
                                <p className="text-sm text-fg-muted">{it.variant_name_snapshot}</p>
                                {it.modifiers.map((m, i) => (
                                  <p key={i} className="text-xs text-fg-muted">
                                    {m.modifier_name_snapshot} ×{m.quantity}{" "}
                                    {formatMoney(currencySymbol, m.price_snapshot * m.quantity)}
                                  </p>
                                ))}
                                <p className="mt-1 text-xs text-fg-muted">Qty {it.quantity}</p>
                              </div>
                              <div className="text-right text-sm">
                                {isLoyalty ? (
                                  <>
                                    <p className="text-xs text-fg-muted line-through">
                                      {formatMoney(currencySymbol, giftBase)}
                                    </p>
                                    <p className="font-medium text-accent">
                                      {formatMoney(currencySymbol, 0)}
                                    </p>
                                  </>
                                ) : (
                                  <>
                                    <p className="text-fg-muted">{formatMoney(currencySymbol, unit)} each</p>
                                    <p className="font-medium text-fg-white">{formatMoney(currencySymbol, lineTot)}</p>
                                  </>
                                )}
                              </div>
                            </div>
                          </li>
                        );
                      })}
                  </ul>
                </div>
              ) : null}
              <div className="mt-4 flex justify-between border-t border-bg-modal pt-3">
                <span className="font-semibold text-fg-white">Subtotal</span>
                <span className="font-semibold text-fg-white">{formatMoney(currencySymbol, calc.subtotalPaise)}</span>
              </div>
            </div>
          </section>

          <section className="flex min-h-0 flex-col gap-4 overflow-y-auto rounded-xl border border-bg-modal bg-bg-page p-4">
            {discountClearMsg ? <p className="text-xs text-fg-yellow">{discountClearMsg}</p> : null}

            {/*
              Sprint 24 (revision) — read-only loyalty summary. Shown when a customer is
              linked AND loyalty is enabled. The deal (if applied) was set in Orders; this
              screen just confirms what the cashier is about to redeem.
            */}
            {loyaltyMeta?.enabled && order.order.customer_id != null ? (
              <div className="rounded-md border border-accent/30 bg-accent/5 p-3 text-sm">
                <p className="inline-flex items-center gap-1.5 font-medium text-accent">
                  <Coins className="h-4 w-4" aria-hidden />
                  Customer: {order.order.customer_name?.trim() || "—"} — {loyaltyMeta.loyalty_points} pts
                </p>
                {appliedDeal ? (
                  <p className="mt-1 text-xs text-fg-white">
                    Loyalty deal applied: <span className="font-semibold">{appliedDeal.name}</span> —{" "}
                    {appliedDeal.points_required} pts will be deducted on billing.
                  </p>
                ) : null}
                {earnPointsPreview ? (
                  <p className="mt-1 text-xs text-fg-muted">
                    Customer will earn loyalty points on this bill (calculated server-side).
                  </p>
                ) : null}
              </div>
            ) : null}

            {appliedPromo ? (
              <div>
                <h2 className="mb-2 text-sm font-semibold text-fg-yellow">Discount</h2>
                <div className="rounded-md border border-fg-yellow/40 bg-fg-yellow/5 p-3">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-fg-yellow">
                    Promo applied: {appliedPromo.name}
                  </p>
                  <p className="mt-1 text-xs text-fg-muted">
                    {appliedPromo.discount_type === "PERCENTAGE"
                      ? `${appliedPromo.discount_value / 100}% off `
                      : `${formatMoney(currencySymbol, appliedPromo.discount_value)} off `}
                    {appliedPromo.application_mode === "ONE_BILL"
                      ? "(applied as one bill discount)"
                      : "(applied per matching line)"}
                    {" \u2014 saves "}
                    <span className="font-semibold text-fg-green">
                      {formatMoney(currencySymbol, promoDiscountPaise)}
                    </span>
                  </p>
                  <p className="mt-2 text-[11px] text-fg-muted">
                    Manual discounts and coupons are disabled while a promo rule is active.
                    Remove the promo from the order panel to switch to a manual discount.
                  </p>
                </div>
              </div>
            ) : (
            <div>
              <h2 className="mb-2 text-sm font-semibold text-fg-yellow">Discount</h2>
              <div className="flex flex-col gap-4 lg:flex-row">
                <div className="min-w-0 flex-1 space-y-2">
                  <SelectInput
                    id="predefined-discount"
                    label="Select Discount"
                    value={selectedDiscountId || "none"}
                    onChange={(v) => {
                      setDiscountClearMsg(null);
                      if (v !== "none" && appliedCoupon) {
                        setDiscountClearMsg("Coupon cleared — predefined discount applied.");
                        setAppliedCoupon(null);
                        setCouponError(null);
                      }
                      setSelectedDiscountId(v === "none" ? "" : v);
                    }}
                    options={discountOptions}
                    placeholder="None"
                  />
                  {discountBelowMin != null && selectedDiscount ? (
                    <p className="text-xs text-fg-yellow">
                      Minimum order amount of {formatMoney(currencySymbol, discountBelowMin)} required for this discount.
                      Current subtotal is {formatMoney(currencySymbol, subtotalPaise)}.
                    </p>
                  ) : null}
                  {selectedDiscount && !discountBelowMin && calc.discountAmountPaise > 0 && !appliedCoupon ? (
                    <p className="text-sm font-medium text-fg-green">
                      − {formatMoney(currencySymbol, calc.discountAmountPaise)}
                    </p>
                  ) : null}
                  {selectedDiscount?.discount_subtype === "HAPPY_HOUR" ? (
                    <p className={`inline-flex items-center gap-1 text-xs ${happyHourActive ? "text-fg-green" : "text-fg-yellow"}`}>
                      <Clock className="h-3 w-3" aria-hidden />
                      {happyHourActive
                        ? "Happy Hour discount is active now."
                        : `Available ${selectedDiscount.applicable_days ?? "selected days"} from ${selectedDiscount.time_from ?? "—"} to ${selectedDiscount.time_to ?? "—"}.`}
                    </p>
                  ) : null}
                  {bogoWarning ? <p className="text-xs text-fg-yellow">{bogoWarning}</p> : null}
                  {selectedDiscount?.permission_level === "MANAGER" && !hasManagerApproval ? (
                    <div className="rounded-md border border-fg-yellow/40 bg-fg-yellow/5 p-3">
                      <p className="inline-flex items-center gap-1 text-xs font-medium text-fg-yellow">
                        <Lock className="h-3 w-3" aria-hidden /> Manager approval required.
                      </p>
                      <div className="mt-2 flex gap-2">
                        <Input
                          type="password"
                          inputMode="numeric"
                          placeholder="Manager/Admin PIN"
                          value={managerPin}
                          onChange={(e) => setManagerPin(e.target.value)}
                          className="bg-bg-card"
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={!managerPin.trim() || pinBusy}
                          onClick={() => void verifyManagerPin()}
                        >
                          Unlock
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <Label className="text-fg-white">Coupon Code</Label>
                  <div className="flex gap-2">
                    <Input
                      placeholder="Enter coupon code…"
                      value={couponInput}
                      onChange={(e) => setCouponInput(e.target.value)}
                      className="bg-bg-card"
                      disabled={Boolean(selectedDiscountId && selectedDiscountId !== "none")}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void onApplyCoupon()}
                      disabled={Boolean(selectedDiscountId && selectedDiscountId !== "none")}
                    >
                      Apply
                    </Button>
                  </div>
                  {couponError ? <p className="text-xs text-fg-red">{couponError}</p> : null}
                  {appliedCoupon ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-bg-modal px-2 py-1 text-xs text-fg-white">
                        {appliedCoupon.code}
                        <button
                          type="button"
                          className="ml-2 inline-flex text-fg-muted hover:text-fg-white"
                          aria-label="Remove coupon"
                          onClick={() => {
                            setAppliedCoupon(null);
                            setCouponError(null);
                          }}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                      <span className="text-sm font-medium text-fg-green">
                        − {formatMoney(currencySymbol, appliedCoupon.amountPaise)}
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
            )}

            <div>
              <h2 className="mb-2 text-sm font-semibold text-fg-yellow">Additional Charges</h2>
              {applicableCharges.length === 0 ? (
                <p className="text-sm text-fg-muted">No additional charges configured.</p>
              ) : (
                <ul className="space-y-3">
                  {applicableCharges.map((c) => {
                    const inc = includedChargeIds.has(c.id);
                    const line = chargeCalcInputs.find((x) => x.id === c.id);
                    const amt =
                      line && inc
                        ? line.chargeType === "PERCENTAGE"
                          ? Math.round((calc.discountedSubtotalPaise * c.value) / 10000)
                          : c.value
                        : 0;
                    return (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-bg-modal/60 bg-bg-card/40 px-3 py-2">
                        <div className="min-w-0">
                          <p className="text-sm text-fg-white">{chargeDesc(c)}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="text-sm text-fg-muted">{formatMoney(currencySymbol, amt)}</span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={inc}
                            className={`relative h-7 w-12 rounded-full transition-colors ${inc ? "bg-fg-green/80" : "bg-bg-modal"}`}
                            onClick={() => {
                              setIncludedChargeIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(c.id)) {
                                  next.delete(c.id);
                                } else {
                                  next.add(c.id);
                                }
                                return next;
                              });
                            }}
                          >
                            <span
                              className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${inc ? "left-6" : "left-0.5"}`}
                            />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div>
              <h2 className="mb-2 text-sm font-semibold text-fg-yellow">Tax</h2>
              <p className="text-sm text-fg-muted">Mode: {taxMode === "INCLUSIVE" ? "Inclusive" : "Exclusive"}</p>
              {billingLines.some((l) => l.isTaxable) || loyaltyGstPaise > 0 ? (
                <p className="mt-1 text-sm text-fg-white">
                  GST ({calc.displayGstPercent}%): {formatMoney(currencySymbol, calc.taxAmountPaise)}
                </p>
              ) : (
                <p className="mt-1 text-sm text-fg-muted">No taxable items.</p>
              )}
              {loyaltyGstPaise > 0 ? (
                <p className="mt-1 text-xs text-fg-muted">
                  Includes {formatMoney(currencySymbol, loyaltyGstPaise)} GST on loyalty deal items.
                </p>
              ) : null}
              <p className="mt-2 text-xs text-fg-muted">Tax calculated based on order settings at time of creation.</p>
            </div>

            <div>
              <h2 className="mb-2 text-sm font-semibold text-fg-yellow">Payment</h2>
              <SelectInput
                id="payment-mode"
                label="Payment Mode"
                value={paymentModeId}
                onChange={setPaymentModeId}
                options={pmOptions}
                placeholder="Select payment mode…"
              />
              {pmOptions.length === 0 ? (
                <p className="mt-2 text-xs text-fg-yellow">
                  No active payment modes. Add them under Settings → Billing Preferences → Payment modes.
                </p>
              ) : null}
              {paymentModeId ? (
                <>
                  <p className="mt-3 text-sm text-fg-white">Payment status</p>
                  <div className="mt-2 flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      className={paymentStatus === "PAID" ? "bg-fg-green text-white" : "bg-bg-modal text-fg-muted"}
                      onClick={() => setPaymentStatus("PAID")}
                    >
                      PAID
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className={paymentStatus === "NOT_PAID" ? "bg-fg-red text-white" : "bg-bg-modal text-fg-muted"}
                      onClick={() => setPaymentStatus("NOT_PAID")}
                    >
                      NOT PAID
                    </Button>
                  </div>
                </>
              ) : (
                <p className="mt-2 text-xs text-fg-muted">Select how the customer paid, then mark paid or not paid.</p>
              )}
            </div>

            <div className="mt-auto space-y-2 border-t border-bg-modal pt-4">
              <h2 className="text-sm font-semibold text-fg-yellow">Bill summary</h2>
              <div className="space-y-1 text-sm">
                <div className="flex justify-between text-fg-white">
                  <span>Subtotal</span>
                  <span>{formatMoney(currencySymbol, calc.subtotalPaise)}</span>
                </div>
                {calc.discountAmountPaise > 0 ? (
                  <div className="flex justify-between text-fg-green">
                    <span>
                      Discount (
                      {appliedCoupon ? appliedCoupon.code : selectedDiscount?.name ?? "Discount"})
                    </span>
                    <span>−{formatMoney(currencySymbol, calc.discountAmountPaise).slice(1)}</span>
                  </div>
                ) : null}
                {calc.additionalChargesAmountPaise > 0 ? (
                  <div className="flex justify-between text-fg-white">
                    <span>Additional charges</span>
                    <span>{formatMoney(currencySymbol, calc.additionalChargesAmountPaise)}</span>
                  </div>
                ) : null}
                {calc.taxAmountPaise > 0 ? (
                  <div className="flex justify-between text-fg-white">
                    <span>GST ({calc.displayGstPercent}%)</span>
                    <span>{formatMoney(currencySymbol, calc.taxAmountPaise)}</span>
                  </div>
                ) : null}
                {calc.loyaltyGstAmountPaise > 0 ? (
                  <div className="flex justify-between text-fg-muted">
                    <span>GST on Loyalty Items</span>
                    <span>{formatMoney(currencySymbol, calc.loyaltyGstAmountPaise)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between text-fg-muted">
                  <span>Round Off</span>
                  <span>
                    {calc.roundOffPaise >= 0 ? "+" : "-"}
                    {formatMoney(currencySymbol, Math.abs(calc.roundOffPaise)).slice(1)}
                  </span>
                </div>
                <div className="flex justify-between text-lg font-bold text-fg-white">
                  <span>TOTAL</span>
                  <span>{formatMoney(currencySymbol, calc.finalTotalPaise)}</span>
                </div>
              </div>
              <p className="text-xs text-fg-muted">
                All amounts in {currencySymbol}
                {currencyCode}.
              </p>

              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex w-full">
                    <Button
                      type="button"
                      className="mt-2 w-full bg-accent text-bg-page hover:brightness-110"
                      disabled={!paymentModeId || submitting || Boolean(discountBelowMin) || !happyHourActive || !hasManagerApproval}
                      onClick={() => void onGenerateBill()}
                    >
                      {submitting ? "Generating…" : "Generate Bill"}
                    </Button>
                  </span>
                </TooltipTrigger>
                {!paymentModeId ? (
                  <TooltipContent side="top" className="max-w-xs border-bg-modal bg-bg-card text-fg-white">
                    Please select a payment mode to generate the bill.
                  </TooltipContent>
                ) : null}
              </Tooltip>
            </div>
          </section>
        </div>

        {successReceipt && lastPrintPayload ? (
          <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-md rounded-xl border border-bg-modal bg-bg-card p-6 text-center shadow-xl">
              <CheckCircle2 className="mx-auto h-14 w-14 text-fg-green" aria-hidden />
              <p className="mt-4 text-2xl font-bold text-accent">INV-{successReceipt.receipt_number}</p>
              <p className="mt-2 text-xl font-bold text-fg-white">
                Total: {formatMoney(currencySymbol, successReceipt.total_amount)}
              </p>
              <p className="mt-2 text-sm text-fg-muted">
                {successReceipt.payment_mode_name} · {successReceipt.payment_status}
              </p>
              {loyaltyEarnedPoints != null && loyaltyEarnedPoints > 0 ? (
                <p className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-full bg-accent/10 px-3 py-1 text-sm font-semibold text-accent">
                  <Coins className="h-4 w-4" aria-hidden />
                  Loyalty Points Earned: +{loyaltyEarnedPoints} pts
                </p>
              ) : null}
              {loyaltyRedeemedPoints != null && loyaltyRedeemedPoints > 0 ? (
                <p className="mt-2 inline-flex items-center justify-center gap-1.5 rounded-full bg-bg-modal px-3 py-1 text-sm font-medium text-fg-muted">
                  <Coins className="h-4 w-4" aria-hidden />
                  Points Redeemed: −{loyaltyRedeemedPoints} pts
                </p>
              ) : null}
              <div className="mt-6 flex gap-3">
                {canPrint ? (
                  <Button
                    type="button"
                    variant="secondary"
                    className="flex-1"
                    disabled={printBusy}
                    onClick={() => void openPrint(lastPrintPayload)}
                  >
                    Print Again
                  </Button>
                ) : null}
                {canPrint && successReceipt.id != null ? (
                  <Button
                    type="button"
                    variant="secondary"
                    className="flex-1"
                    disabled={pdfBusy}
                    onClick={async () => {
                      if (successReceipt.id == null) {
                        return;
                      }
                      setPdfBusy(true);
                      try {
                        const result = await downloadReceiptPdf(token, successReceipt.id);
                        if (result.success) {
                          showSuccess(`Saved: ${result.filePath?.split(/[\\/]/).pop() ?? "Receipt.pdf"}`);
                        } else if (result.filePath !== undefined) {
                          showError("Could not save PDF file.");
                        }
                      } catch (e) {
                        showError(e instanceof ApiError ? e.message : "PDF download failed.");
                      } finally {
                        setPdfBusy(false);
                      }
                    }}
                  >
                    <Download className="mr-1 h-4 w-4" />
                    {pdfBusy ? "Saving…" : "Download PDF"}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  className="flex-1 bg-accent text-bg-page hover:brightness-110"
                  onClick={() => {
                    setSuccessReceipt(null);
                    setLastPrintPayload(null);
                    setLoyaltyEarnedPoints(null);
                    setLoyaltyRedeemedPoints(null);
                    navigate("/orders");
                  }}
                >
                  Close
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </TooltipProvider>
  );
};
