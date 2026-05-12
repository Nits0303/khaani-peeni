import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Pencil, Tag, Ticket, Trash2 } from "lucide-react";
import { previewDiscountOnSubtotalPaise } from "@shared/billing-calc";
import { Button } from "@renderer/components/ui/button";
import { Label } from "@renderer/components/ui/label";
import { DatePicker } from "@renderer/components/ui/date-picker";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { NumberInput } from "@renderer/components/forms/NumberInput";
import { SelectInput } from "@renderer/components/forms/SelectInput";
import { TextInput } from "@renderer/components/forms/TextInput";
import { ToggleSwitch } from "@renderer/components/forms/ToggleSwitch";
import { ApiError, apiDelete, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { cn } from "@renderer/lib/utils";

const EXAMPLE_SUBTOTAL_PAISE = 50_000;

function outletTodayYmd(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatYmdDisplay(ymd: string | null): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return ymd ?? "";
  }
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  if (Number.isNaN(dt.getTime())) {
    return ymd;
  }
  return dt.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

interface DiscountRow {
  id: number;
  name: string;
  discount_type: string;
  value: number;
  min_order_amount: number;
  max_discount_cap: number | null;
  applies_to: string;
  is_active: boolean;
  discount_subtype?: "STANDARD" | "HAPPY_HOUR" | "BOGO";
  permission_level?: "ANY" | "MANAGER";
  time_from?: string | null;
  time_to?: string | null;
  applicable_days?: string | null;
  bogo_buy_variant_id?: number | null;
  bogo_get_variant_id?: number | null;
  bogo_get_discount_percentage?: number;
  created_at: string;
}

interface CouponRow {
  id: number;
  code: string;
  discount_type: string;
  value: number;
  min_order_amount: number;
  max_discount_cap: number | null;
  max_uses: number | null;
  times_used: number;
  valid_from: string | null;
  valid_until: string | null;
  is_active: boolean;
  per_customer_limit?: number;
  created_at: string;
}

const APPLY_OPTIONS = [
  { value: "ALL", label: "All Orders" },
  { value: "DINE_IN", label: "Dine-in Only" },
  { value: "TAKEAWAY", label: "Takeaway Only" },
  { value: "DELIVERY", label: "Delivery Only" },
] as const;

const discountTypeLine = (d: Pick<DiscountRow, "discount_type" | "value">, currencySymbol: string): string => {
  if (d.discount_type === "PERCENTAGE") {
    const p = d.value / 100;
    const s = p % 1 === 0 ? String(p) : p.toFixed(2).replace(/\.?0+$/, "");
    return `${s}% off`;
  }
  return `Flat ${currencySymbol}${(d.value / 100).toFixed(2)}`;
};

const appliesBadgeClass = (t: string): string => {
  if (t === "ALL") {
    return "bg-fg-green/20 text-fg-green";
  }
  if (t === "DINE_IN") {
    return "bg-blue-500/20 text-blue-300";
  }
  if (t === "TAKEAWAY") {
    return "bg-fg-yellow/20 text-fg-yellow";
  }
  if (t === "DELIVERY") {
    return "bg-amber-500/20 text-amber-200";
  }
  return "bg-bg-modal text-fg-muted";
};

const appliesShort = (t: string): string =>
  t === "ALL" ? "ALL" : t === "DINE_IN" ? "DINE-IN" : t === "TAKEAWAY" ? "TAKEAWAY" : t === "DELIVERY" ? "DELIVERY" : t;

function DiscountPreviewBlock(props: {
  currencySymbol: string;
  discountType: "FLAT" | "PERCENTAGE";
  valuePaise: number;
  minOrderPaise: number;
  capPaise: number | null;
}): JSX.Element {
  const { currencySymbol, discountType, valuePaise, minOrderPaise, capPaise } = props;
  const prev = previewDiscountOnSubtotalPaise({
    discountType,
    value: valuePaise,
    minOrderAmountPaise: minOrderPaise,
    maxDiscountCapPaise: capPaise,
    subtotalPaise: EXAMPLE_SUBTOTAL_PAISE,
  });
  const subRupee = (EXAMPLE_SUBTOTAL_PAISE / 100).toFixed(0);
  if (prev.discountPaise === 0 && EXAMPLE_SUBTOTAL_PAISE < minOrderPaise) {
    return (
      <p className="text-sm text-fg-muted">
        Example: For an order of {currencySymbol}
        {subRupee}, the minimum order of {currencySymbol}
        {(minOrderPaise / 100).toFixed(2)} is not met — no discount would apply.
      </p>
    );
  }
  if (discountType === "PERCENTAGE" && capPaise != null && capPaise > 0 && prev.rawPercentDiscountPaise != null) {
    const raw = prev.rawPercentDiscountPaise;
    const capped = Math.min(raw, capPaise, EXAMPLE_SUBTOTAL_PAISE);
    if (raw > capPaise) {
      return (
        <p className="text-sm text-fg-muted">
          Example: For an order of {currencySymbol}
          {subRupee}, the percentage would give {currencySymbol}
          {(raw / 100).toFixed(2)} off, capped to {currencySymbol}
          {(capped / 100).toFixed(2)}, making the subtotal after discount {currencySymbol}
          {(prev.finalSubtotalPaise / 100).toFixed(2)} (before tax and charges).
        </p>
      );
    }
  }
  return (
    <p className="text-sm text-fg-muted">
      Example: For an order of {currencySymbol}
      {subRupee}, this discount would give {currencySymbol}
      {(prev.discountPaise / 100).toFixed(2)} off, making the subtotal after discount {currencySymbol}
      {(prev.finalSubtotalPaise / 100).toFixed(2)} (before tax and charges).
    </p>
  );
}

export const DiscountsCouponsPreferences = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const timezone = useSettingsStore((s) => s.outlet.timezone ?? "UTC");
  const { showSuccess, showError } = useToast();

  const [discounts, setDiscounts] = useState<DiscountRow[]>([]);
  const [coupons, setCoupons] = useState<CouponRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [discToggle, setDiscToggle] = useState<Record<number, "idle" | "saving" | "saved">>({});
  const [coupToggle, setCoupToggle] = useState<Record<number, "idle" | "saving" | "saved">>({});

  const [discModal, setDiscModal] = useState<{ mode: "add" } | { mode: "edit"; row: DiscountRow } | null>(null);
  const [discDelete, setDiscDelete] = useState<DiscountRow | null>(null);
  const [discName, setDiscName] = useState("");
  const [discType, setDiscType] = useState<"FLAT" | "PERCENTAGE">("FLAT");
  const [discValueInput, setDiscValueInput] = useState("");
  const [discMinOrder, setDiscMinOrder] = useState("0");
  const [discCap, setDiscCap] = useState("");
  const [discApply, setDiscApply] = useState("ALL");
  const [discSubtype, setDiscSubtype] = useState<"STANDARD" | "HAPPY_HOUR" | "BOGO">("STANDARD");
  const [discPermission, setDiscPermission] = useState<"ANY" | "MANAGER">("ANY");
  const [discTimeFrom, setDiscTimeFrom] = useState("17:00");
  const [discTimeTo, setDiscTimeTo] = useState("19:00");
  const [discDays, setDiscDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [discBogoBuy, setDiscBogoBuy] = useState("");
  const [discBogoGet, setDiscBogoGet] = useState("");
  const [discBogoPct, setDiscBogoPct] = useState("100");
  const [discSaving, setDiscSaving] = useState(false);

  const [coupModal, setCoupModal] = useState<{ mode: "add" } | { mode: "edit"; row: CouponRow } | null>(null);
  const [coupDelete, setCoupDelete] = useState<CouponRow | null>(null);
  const [coupCode, setCoupCode] = useState("");
  const [coupType, setCoupType] = useState<"FLAT" | "PERCENTAGE">("FLAT");
  const [coupValueInput, setCoupValueInput] = useState("");
  const [coupMinOrder, setCoupMinOrder] = useState("0");
  const [coupCap, setCoupCap] = useState("");
  const [coupLimited, setCoupLimited] = useState(false);
  const [coupMaxUses, setCoupMaxUses] = useState("100");
  const [coupPerCustomerLimited, setCoupPerCustomerLimited] = useState(false);
  const [coupPerCustomerLimit, setCoupPerCustomerLimit] = useState("1");
  const [coupValidFrom, setCoupValidFrom] = useState("");
  const [coupValidUntil, setCoupValidUntil] = useState("");
  const [coupSaving, setCoupSaving] = useState(false);
  const [codeCheck, setCodeCheck] = useState<"idle" | "checking" | "ok" | "taken">("idle");

  const loadAll = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const [d, c] = await Promise.all([
        apiGet<{ discounts: DiscountRow[] }>("/api/discounts?manage=1", token),
        apiGet<{ coupons: CouponRow[] }>("/api/coupons", token),
      ]);
      setDiscounts(d.discounts ?? []);
      setCoupons(c.coupons ?? []);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load discounts or coupons."));
    } finally {
      setLoading(false);
    }
  }, [token, showError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const todayYmd = useMemo(() => outletTodayYmd(timezone), [timezone]);

  const couponStats = useMemo(() => {
    let active = 0;
    let expired = 0;
    let fullyUsed = 0;
    for (const c of coupons) {
      if (c.is_active) {
        active += 1;
      }
      if (c.valid_until && c.valid_until < todayYmd) {
        expired += 1;
      }
      if (c.max_uses != null && c.times_used >= c.max_uses) {
        fullyUsed += 1;
      }
    }
    return { total: coupons.length, active, expired, fullyUsed };
  }, [coupons, todayYmd]);

  useEffect(() => {
    if (discModal?.mode === "edit") {
      const r = discModal.row;
      setDiscName(r.name);
      setDiscType(r.discount_type === "PERCENTAGE" ? "PERCENTAGE" : "FLAT");
      setDiscValueInput(
        r.discount_type === "PERCENTAGE" ? String(r.value / 100) : String(r.value / 100)
      );
      setDiscMinOrder(String(r.min_order_amount / 100));
      setDiscCap(r.max_discount_cap != null ? String(r.max_discount_cap / 100) : "");
      setDiscApply(r.applies_to);
      setDiscSubtype(r.discount_subtype ?? "STANDARD");
      setDiscPermission(r.permission_level ?? "ANY");
      setDiscTimeFrom(r.time_from ?? "17:00");
      setDiscTimeTo(r.time_to ?? "19:00");
      try {
        setDiscDays(JSON.parse(r.applicable_days ?? "[1,2,3,4,5]") as number[]);
      } catch {
        setDiscDays([1, 2, 3, 4, 5]);
      }
      setDiscBogoBuy(r.bogo_buy_variant_id != null ? String(r.bogo_buy_variant_id) : "");
      setDiscBogoGet(r.bogo_get_variant_id != null ? String(r.bogo_get_variant_id) : "");
      setDiscBogoPct(String((r.bogo_get_discount_percentage ?? 10000) / 100));
    } else if (discModal?.mode === "add") {
      setDiscName("");
      setDiscType("FLAT");
      setDiscValueInput("");
      setDiscMinOrder("0");
      setDiscCap("");
      setDiscApply("ALL");
      setDiscSubtype("STANDARD");
      setDiscPermission("ANY");
      setDiscTimeFrom("17:00");
      setDiscTimeTo("19:00");
      setDiscDays([1, 2, 3, 4, 5]);
      setDiscBogoBuy("");
      setDiscBogoGet("");
      setDiscBogoPct("100");
    }
  }, [discModal]);

  useEffect(() => {
    if (coupModal?.mode === "edit") {
      const r = coupModal.row;
      setCoupCode(r.code);
      setCoupType(r.discount_type === "PERCENTAGE" ? "PERCENTAGE" : "FLAT");
      setCoupValueInput(String(r.value / 100));
      setCoupMinOrder(String(r.min_order_amount / 100));
      setCoupCap(r.max_discount_cap != null ? String(r.max_discount_cap / 100) : "");
      setCoupLimited(r.max_uses != null);
      setCoupMaxUses(r.max_uses != null ? String(r.max_uses) : "100");
      setCoupPerCustomerLimited((r.per_customer_limit ?? 0) > 0);
      setCoupPerCustomerLimit(String(r.per_customer_limit && r.per_customer_limit > 0 ? r.per_customer_limit : 1));
      setCoupValidFrom(r.valid_from ?? "");
      setCoupValidUntil(r.valid_until ?? "");
    } else if (coupModal?.mode === "add") {
      setCoupCode("");
      setCoupType("FLAT");
      setCoupValueInput("");
      setCoupMinOrder("0");
      setCoupCap("");
      setCoupLimited(false);
      setCoupMaxUses("100");
      setCoupPerCustomerLimited(false);
      setCoupPerCustomerLimit("1");
      setCoupValidFrom("");
      setCoupValidUntil("");
    }
  }, [coupModal]);

  useEffect(() => {
    if (coupModal?.mode !== "add" || !token) {
      setCodeCheck("idle");
      return;
    }
    const code = coupCode.trim().toUpperCase();
    if (code.length < 2) {
      setCodeCheck("idle");
      return;
    }
    setCodeCheck("checking");
    const t = window.setTimeout(() => {
      void (async (): Promise<void> => {
        try {
          const res = await apiGet<{ in_use: boolean }>(
            `/api/coupons/check-code?code=${encodeURIComponent(code)}`,
            token
          );
          setCodeCheck(res.in_use ? "taken" : "ok");
        } catch {
          setCodeCheck("idle");
        }
      })();
    }, 400);
    return () => window.clearTimeout(t);
  }, [coupCode, coupModal, token]);

  const parseRupeeToPaise = (s: string): number | null => {
    const n = Number.parseFloat(s.trim());
    if (!Number.isFinite(n) || n < 0) {
      return null;
    }
    return Math.round(n * 100);
  };

  const parsePercentToStored = (s: string): number | null => {
    const n = Number.parseFloat(s.trim());
    if (!Number.isFinite(n) || n <= 0 || n > 100) {
      return null;
    }
    return Math.round(n * 100);
  };

  const setDiscToggleState = (id: number, st: "idle" | "saving" | "saved"): void => {
    setDiscToggle((prev) => ({ ...prev, [id]: st }));
    if (st === "saved") {
      window.setTimeout(() => {
        setDiscToggle((prev) => ({ ...prev, [id]: "idle" }));
      }, 2000);
    }
  };

  const toggleDiscountActive = async (row: DiscountRow, active: boolean): Promise<void> => {
    if (!token) {
      return;
    }
    setDiscToggleState(row.id, "saving");
    try {
      const updated = await apiPut<DiscountRow>(`/api/discounts/${row.id}`, { is_active: active }, token);
      setDiscounts((prev) => prev.map((x) => (x.id === row.id ? updated : x)));
      setDiscToggleState(row.id, "saved");
    } catch {
      showError("Could not update discount.");
      setDiscToggleState(row.id, "idle");
    }
  };

  const saveDiscountModal = async (): Promise<void> => {
    if (!token) {
      return;
    }
    const name = discName.trim();
    if (!name) {
      showError("Enter a discount name.");
      return;
    }
    let valuePaise: number;
    if (discType === "FLAT") {
      const p = parseRupeeToPaise(discValueInput);
      if (p == null || p <= 0) {
        showError("Enter a flat amount greater than zero.");
        return;
      }
      valuePaise = p;
    } else {
      const st = parsePercentToStored(discValueInput);
      if (st == null || st < 1) {
        showError("Percentage must be between 0.01 and 100.");
        return;
      }
      valuePaise = st;
    }
    const minP = parseRupeeToPaise(discMinOrder) ?? 0;
    let capP: number | null = null;
    if (discType === "PERCENTAGE") {
      if (discCap.trim()) {
        const c = parseRupeeToPaise(discCap);
        if (c == null || c <= 0) {
          showError("Enter a valid cap amount or leave blank.");
          return;
        }
        capP = c;
      }
    }
    if (discSubtype === "HAPPY_HOUR") {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(discTimeFrom) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(discTimeTo)) {
        showError("Happy Hour requires a valid time range.");
        return;
      }
      if (discDays.length === 0) {
        showError("Select at least one Happy Hour day.");
        return;
      }
      if (discType !== "PERCENTAGE") {
        showError("Happy Hour discounts must use percentage.");
        return;
      }
    }
    const bogoPct = Number.parseFloat(discBogoPct);
    if (discSubtype === "BOGO") {
      if (!Number.isInteger(Number(discBogoBuy)) || !Number.isInteger(Number(discBogoGet))) {
        showError("BOGO requires buy and get variant IDs.");
        return;
      }
      if (!Number.isFinite(bogoPct) || bogoPct <= 0 || bogoPct > 100) {
        showError("BOGO get item discount must be between 0.01 and 100%.");
        return;
      }
    }
    setDiscSaving(true);
    try {
      const body = {
        name,
        discount_type: discType,
        value: valuePaise,
        min_order_amount: minP,
        max_discount_cap: discType === "PERCENTAGE" ? capP : null,
        applies_to: discApply,
        discount_subtype: discSubtype,
        permission_level: discPermission,
        time_from: discSubtype === "HAPPY_HOUR" ? discTimeFrom : null,
        time_to: discSubtype === "HAPPY_HOUR" ? discTimeTo : null,
        applicable_days: discSubtype === "HAPPY_HOUR" ? discDays : null,
        bogo_buy_variant_id: discSubtype === "BOGO" ? Number(discBogoBuy) : null,
        bogo_get_variant_id: discSubtype === "BOGO" ? Number(discBogoGet) : null,
        bogo_get_discount_percentage: discSubtype === "BOGO" ? Math.round(bogoPct * 100) : 10000,
      };
      if (discModal?.mode === "add") {
        const created = await apiPost<DiscountRow>("/api/discounts", body, token);
        setDiscounts((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
        showSuccess("Discount created successfully.");
      } else if (discModal?.mode === "edit") {
        const updated = await apiPut<DiscountRow>(`/api/discounts/${discModal.row.id}`, body, token);
        setDiscounts((prev) => prev.map((x) => (x.id === updated.id ? updated : x)).sort((a, b) => a.name.localeCompare(b.name)));
        showSuccess("Discount updated.");
      }
      setDiscModal(null);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not save discount.");
    } finally {
      setDiscSaving(false);
    }
  };

  const confirmDeleteDiscount = async (): Promise<void> => {
    if (!discDelete || !token) {
      return;
    }
    try {
      await apiDelete(`/api/discounts/${discDelete.id}`, token);
      setDiscounts((prev) => prev.filter((x) => x.id !== discDelete.id));
      showSuccess("Discount deleted.");
      setDiscDelete(null);
    } catch {
      showError("Could not delete discount.");
      setDiscDelete(null);
    }
  };

  const setCoupToggleState = (id: number, st: "idle" | "saving" | "saved"): void => {
    setCoupToggle((prev) => ({ ...prev, [id]: st }));
    if (st === "saved") {
      window.setTimeout(() => {
        setCoupToggle((prev) => ({ ...prev, [id]: "idle" }));
      }, 2000);
    }
  };

  const toggleCouponActive = async (row: CouponRow, active: boolean): Promise<void> => {
    if (!token) {
      return;
    }
    setCoupToggleState(row.id, "saving");
    try {
      const updated = await apiPut<CouponRow>(`/api/coupons/${row.id}`, { is_active: active }, token);
      setCoupons((prev) => prev.map((x) => (x.id === row.id ? updated : x)));
      setCoupToggleState(row.id, "saved");
    } catch {
      showError("Could not update coupon.");
      setCoupToggleState(row.id, "idle");
    }
  };

  const saveCouponModal = async (): Promise<void> => {
    if (!token || coupModal == null) {
      return;
    }
    const mode = coupModal.mode;
    if (mode === "add") {
      const code = coupCode.trim().toUpperCase();
      if (!code || codeCheck === "taken") {
        showError("Enter a unique coupon code.");
        return;
      }
    }
    let valuePaise: number;
    if (coupType === "FLAT") {
      const p = parseRupeeToPaise(coupValueInput);
      if (p == null || p <= 0) {
        showError("Enter a flat amount greater than zero.");
        return;
      }
      valuePaise = p;
    } else {
      const st = parsePercentToStored(coupValueInput);
      if (st == null || st < 1) {
        showError("Percentage must be between 0.01 and 100.");
        return;
      }
      valuePaise = st;
    }
    const minP = parseRupeeToPaise(coupMinOrder) ?? 0;
    let capP: number | null = null;
    if (coupType === "PERCENTAGE" && coupCap.trim()) {
      const c = parseRupeeToPaise(coupCap);
      if (c == null || c <= 0) {
        showError("Enter a valid cap amount or leave blank.");
        return;
      }
      capP = c;
    }
    let maxUses: number | null = null;
    if (coupLimited) {
      const n = Number.parseInt(coupMaxUses, 10);
      if (!Number.isInteger(n) || n < 1) {
        showError("Usage limit must be at least 1.");
        return;
      }
      maxUses = n;
    }
    let perCustomerLimit = 0;
    if (coupPerCustomerLimited) {
      const n = Number.parseInt(coupPerCustomerLimit, 10);
      if (!Number.isInteger(n) || n < 1) {
        showError("Per-customer limit must be at least 1.");
        return;
      }
      perCustomerLimit = n;
    }
    const vf = coupValidFrom.trim() || null;
    const vu = coupValidUntil.trim() || null;
    if (vf && !/^\d{4}-\d{2}-\d{2}$/.test(vf)) {
      showError("Valid From must be a complete date.");
      return;
    }
    if (vu && !/^\d{4}-\d{2}-\d{2}$/.test(vu)) {
      showError("Valid Until must be a complete date.");
      return;
    }
    if (vf && vu && vf > vu) {
      showError("Valid Until must be on or after Valid From.");
      return;
    }

    setCoupSaving(true);
    try {
      if (mode === "add") {
        const body = {
          code: coupCode.trim().toUpperCase(),
          discount_type: coupType,
          value: valuePaise,
          min_order_amount: minP,
          max_discount_cap: coupType === "PERCENTAGE" ? capP : null,
          max_uses: maxUses,
          per_customer_limit: perCustomerLimit,
          valid_from: vf,
          valid_until: vu,
        };
        const created = await apiPost<CouponRow>("/api/coupons", body, token);
        setCoupons((prev) => [created, ...prev]);
        showSuccess("Coupon created successfully.");
      } else if (mode === "edit") {
        const body = {
          discount_type: coupType,
          value: valuePaise,
          min_order_amount: minP,
          max_discount_cap: coupType === "PERCENTAGE" ? capP : null,
          max_uses: maxUses,
          per_customer_limit: perCustomerLimit,
          valid_from: vf,
          valid_until: vu,
        };
        const updated = await apiPut<CouponRow & { warning?: string }>(
          `/api/coupons/${coupModal.row.id}`,
          body,
          token
        );
        setCoupons((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
        if (updated.warning === "MAX_USES_AT_OR_BELOW_USAGE") {
          showSuccess("Coupon updated. Usage limit is at or below times already used.");
        } else {
          showSuccess("Coupon updated.");
        }
      }
      setCoupModal(null);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not save coupon.");
    } finally {
      setCoupSaving(false);
    }
  };

  const confirmDeleteCoupon = async (): Promise<void> => {
    if (!coupDelete || !token) {
      return;
    }
    try {
      await apiDelete(`/api/coupons/${coupDelete.id}`, token);
      setCoupons((prev) => prev.filter((x) => x.id !== coupDelete.id));
      showSuccess("Coupon deleted.");
      setCoupDelete(null);
    } catch {
      showError("Could not delete coupon.");
      setCoupDelete(null);
    }
  };

  const discFormValid =
    discName.trim().length > 0 &&
    (discType === "FLAT"
      ? parseRupeeToPaise(discValueInput) != null && (parseRupeeToPaise(discValueInput) as number) > 0
      : parsePercentToStored(discValueInput) != null);

  const coupFormValid =
    (coupModal?.mode === "edit" || (coupCode.trim().length >= 2 && codeCheck === "ok")) &&
    (coupModal?.mode === "edit" || codeCheck !== "checking") &&
    (coupType === "FLAT"
      ? parseRupeeToPaise(coupValueInput) != null && (parseRupeeToPaise(coupValueInput) as number) > 0
      : parsePercentToStored(coupValueInput) != null) &&
    (!coupLimited || (Number.parseInt(coupMaxUses, 10) >= 1 && Number.isInteger(Number.parseInt(coupMaxUses, 10)))) &&
    (!coupPerCustomerLimited ||
      (Number.parseInt(coupPerCustomerLimit, 10) >= 1 && Number.isInteger(Number.parseInt(coupPerCustomerLimit, 10))));

  const valuePaisePreview = (() => {
    if (discType === "FLAT") {
      return parseRupeeToPaise(discValueInput) ?? 0;
    }
    return parsePercentToStored(discValueInput) ?? 0;
  })();
  const minPaisePreview = parseRupeeToPaise(discMinOrder) ?? 0;
  const capPaisePreview =
    discType === "PERCENTAGE" && discCap.trim() ? parseRupeeToPaise(discCap) : null;

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-40 animate-pulse rounded-xl bg-bg-modal" />
        <div className="h-40 animate-pulse rounded-xl bg-bg-modal" />
      </div>
    );
  }

  return (
    <>
      <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-medium text-fg-white">Discounts</h2>
            <p className="mt-1 text-sm text-fg-muted">
              Predefined rules cashiers pick at billing. Filtered by order type automatically.
            </p>
          </div>
          <Button type="button" className="bg-accent hover:brightness-110" onClick={() => setDiscModal({ mode: "add" })}>
            Add Discount
          </Button>
        </div>

        {discounts.length === 0 ? (
          <div className="mt-8 flex flex-col items-center py-10 text-center">
            <Tag className="h-12 w-12 text-fg-muted" aria-hidden />
            <p className="mt-4 max-w-md text-sm text-fg-muted">
              No discounts configured. Create your first discount to offer customers savings at billing.
            </p>
            <Button type="button" className="mt-4 bg-accent hover:brightness-110" onClick={() => setDiscModal({ mode: "add" })}>
              Create Discount
            </Button>
          </div>
        ) : (
          <ul className="mt-4 space-y-3">
            {discounts.map((row) => (
              <li
                key={row.id}
                className="rounded-lg border border-bg-modal bg-bg-page/40 px-4 py-3"
              >
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-fg-white">{row.name}</p>
                    <p className="text-sm text-fg-muted">{discountTypeLine(row, currencySymbol)}</p>
                    <p className="mt-1 text-xs text-fg-muted">
                      {row.min_order_amount > 0
                        ? `Min. order: ${currencySymbol}${(row.min_order_amount / 100).toFixed(2)}`
                        : "No minimum"}
                      {" · "}
                      {row.discount_type === "PERCENTAGE" ? (
                        row.max_discount_cap != null && row.max_discount_cap > 0 ? (
                          <>Cap: {currencySymbol}{(row.max_discount_cap / 100).toFixed(2)}</>
                        ) : (
                          "No cap"
                        )
                      ) : (
                        "—"
                      )}
                    </p>
                    <span className={cn("mt-2 inline-block rounded-full px-2 py-0.5 text-xs", appliesBadgeClass(row.applies_to))}>
                      {appliesShort(row.applies_to)}
                    </span>
                  </div>
                  <div className="flex flex-col items-end gap-2 sm:flex-row sm:items-center">
                    <div className="flex flex-col items-end gap-0.5">
                      <ToggleSwitch
                        id={`disc-act-${row.id}`}
                        ariaLabel="Active"
                        checked={row.is_active}
                        onCheckedChange={(c) => void toggleDiscountActive(row, c)}
                      />
                      <span className="text-[10px] text-fg-muted">
                        {discToggle[row.id] === "saving" ? "Saving…" : discToggle[row.id] === "saved" ? "Saved" : ""}
                      </span>
                    </div>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setDiscModal({ mode: "edit", row })}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setDiscDelete(row)}>
                      <Trash2 className="h-4 w-4 text-fg-red" />
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-medium text-fg-white">Coupons</h2>
            <p className="mt-1 text-sm text-fg-muted">Codes customers or staff enter at billing. Usage and dates apply per coupon.</p>
          </div>
          <Button type="button" className="bg-accent hover:brightness-110" onClick={() => setCoupModal({ mode: "add" })}>
            Add Coupon
          </Button>
        </div>

        {coupons.length > 0 ? (
          <p className="mt-4 text-sm text-fg-muted">
            Total Coupons: {couponStats.total} · Active: {couponStats.active} · Expired: {couponStats.expired} · Fully Used:{" "}
            {couponStats.fullyUsed}
          </p>
        ) : null}

        {coupons.length === 0 ? (
          <div className="mt-8 flex flex-col items-center py-10 text-center">
            <Ticket className="h-12 w-12 text-fg-muted" aria-hidden />
            <p className="mt-4 max-w-md text-sm text-fg-muted">
              No coupons configured. Create coupon codes to offer targeted discounts to customers.
            </p>
            <Button type="button" className="mt-4 bg-accent hover:brightness-110" onClick={() => setCoupModal({ mode: "add" })}>
              Create Coupon
            </Button>
          </div>
        ) : (
          <ul className="mt-4 space-y-4">
            {coupons.map((row) => {
              const limited = row.max_uses != null;
              const pct =
                limited && row.max_uses! > 0 ? Math.min(100, Math.round((row.times_used / row.max_uses!) * 100)) : 0;
              const fullUse = limited && row.times_used >= row.max_uses!;
              const untilPast = row.valid_until && row.valid_until < todayYmd;
              const validity =
                !row.valid_from && !row.valid_until ? (
                  <span className="text-fg-muted">Always valid</span>
                ) : !row.valid_from && row.valid_until ? (
                  <span className={untilPast ? "text-fg-red" : "text-fg-green"}>
                    Expires {formatYmdDisplay(row.valid_until)}
                  </span>
                ) : row.valid_from && !row.valid_until ? (
                  <span className="text-fg-muted">Valid from {formatYmdDisplay(row.valid_from)}</span>
                ) : (
                  <span className="text-fg-muted">
                    {formatYmdDisplay(row.valid_from)} — {formatYmdDisplay(row.valid_until)}
                  </span>
                );
              return (
                <li key={row.id} className="rounded-lg border border-bg-modal bg-bg-page/40 px-4 py-3">
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <code className="rounded-md bg-bg-modal px-2 py-1 font-mono text-sm text-fg-white">{row.code}</code>
                      <p className="mt-2 text-sm text-fg-muted">{discountTypeLine(row, currencySymbol)}</p>
                      <p className="mt-1 text-xs text-fg-muted">
                        {row.min_order_amount > 0
                          ? `Min. order: ${currencySymbol}${(row.min_order_amount / 100).toFixed(2)}`
                          : "No minimum"}
                      </p>
                      <p className={cn("mt-1 text-sm", fullUse ? "text-accent" : "text-fg-green")}>
                        {limited
                          ? `Used ${row.times_used} / ${row.max_uses} times`
                          : `Used ${row.times_used} times (unlimited)`}
                      </p>
                      <p className="mt-1 text-xs text-fg-muted">
                        {(row.per_customer_limit ?? 0) > 0
                          ? `Per-customer limit: ${row.per_customer_limit} use${row.per_customer_limit === 1 ? "" : "s"}`
                          : "No per-customer limit"}
                      </p>
                      {limited ? (
                        <div className="mt-2 h-2 w-full max-w-xs overflow-hidden rounded-full bg-bg-modal">
                          <div
                            className={cn("h-full rounded-full transition-all", fullUse ? "bg-fg-red" : "bg-accent")}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      ) : null}
                      <p className="mt-2 text-xs">{validity}</p>
                    </div>
                    <div className="flex flex-col items-end gap-2 sm:flex-row sm:items-center">
                      <div className="flex flex-col items-end gap-0.5">
                        <ToggleSwitch
                          id={`coup-act-${row.id}`}
                          ariaLabel="Active"
                          checked={row.is_active}
                          onCheckedChange={(c) => void toggleCouponActive(row, c)}
                        />
                        <span className="text-[10px] text-fg-muted">
                          {coupToggle[row.id] === "saving" ? "Saving…" : coupToggle[row.id] === "saved" ? "Saved" : ""}
                        </span>
                      </div>
                      <Button type="button" variant="secondary" size="sm" onClick={() => setCoupModal({ mode: "edit", row })}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button type="button" variant="secondary" size="sm" onClick={() => setCoupDelete(row)}>
                        <Trash2 className="h-4 w-4 text-fg-red" />
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Dialog.Root
        open={discModal !== null}
        onOpenChange={(o) => {
          if (!o) {
            setDiscModal(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] max-h-[90vh] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">
              {discModal?.mode === "edit" ? `Edit Discount — ${discModal.row.name}` : "Create Discount"}
            </Dialog.Title>
            <div className="mt-4 space-y-4">
              <TextInput
                id="d-name"
                label="Discount Name"
                value={discName}
                onChange={(e) => setDiscName(e.target.value)}
                placeholder="e.g. Happy Hour, Staff Discount, Weekend Special."
              />
              <div className="space-y-2">
                <Label className="text-fg-white">Discount Subtype</Label>
                <div className="grid gap-2 sm:grid-cols-3">
                  {(["STANDARD", "HAPPY_HOUR", "BOGO"] as const).map((kind) => (
                    <label key={kind} className={cn("flex cursor-pointer rounded-lg border p-3", discSubtype === kind ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                      <input
                        type="radio"
                        className="mt-1 mr-2 accent-accent"
                        checked={discSubtype === kind}
                        onChange={() => {
                          setDiscSubtype(kind);
                          if (kind === "HAPPY_HOUR") setDiscType("PERCENTAGE");
                        }}
                      />
                      <span className="text-sm text-fg-white">{kind.replace("_", " ")}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                <Label className="text-fg-white">Discount Type</Label>
                <div className="flex gap-3">
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", discType === "FLAT" ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={discType === "FLAT"} onChange={() => setDiscType("FLAT")} />
                    <span className="text-sm text-fg-white">Flat Amount</span>
                  </label>
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", discType === "PERCENTAGE" ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={discType === "PERCENTAGE"} onChange={() => setDiscType("PERCENTAGE")} />
                    <span className="text-sm text-fg-white">Percentage</span>
                  </label>
                </div>
              </div>
              {discSubtype === "HAPPY_HOUR" ? (
                <div className="rounded-lg border border-bg-modal bg-bg-page/40 p-3">
                  <Label className="text-fg-white">Happy Hour Window</Label>
                  <div className="mt-2 grid gap-3 sm:grid-cols-2">
                    <input type="time" value={discTimeFrom} onChange={(e) => setDiscTimeFrom(e.target.value)} className="h-10 rounded-md border border-bg-modal bg-bg-card px-3 text-fg-white" />
                    <input type="time" value={discTimeTo} onChange={(e) => setDiscTimeTo(e.target.value)} className="h-10 rounded-md border border-bg-modal bg-bg-card px-3 text-fg-white" />
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, idx) => (
                      <label key={d} className="inline-flex items-center gap-1 rounded border border-bg-modal px-2 py-1 text-xs text-fg-white">
                        <input
                          type="checkbox"
                          checked={discDays.includes(idx)}
                          onChange={(e) => setDiscDays((prev) => e.target.checked ? [...new Set([...prev, idx])] : prev.filter((x) => x !== idx))}
                        />
                        {d}
                      </label>
                    ))}
                  </div>
                </div>
              ) : null}
              {discSubtype === "BOGO" ? (
                <div className="rounded-lg border border-bg-modal bg-bg-page/40 p-3">
                  <Label className="text-fg-white">BOGO Variants</Label>
                  <p className="mt-1 text-xs text-fg-muted">Enter variant IDs for the item customer buys and the item discounted/free. The POS will validate availability at billing.</p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <NumberInput id="bogo-buy" label="Buy variant ID" min={1} value={discBogoBuy} onChange={(e) => setDiscBogoBuy(e.target.value)} />
                    <NumberInput id="bogo-get" label="Get variant ID" min={1} value={discBogoGet} onChange={(e) => setDiscBogoGet(e.target.value)} />
                    <NumberInput id="bogo-pct" label="Get item discount" allowDecimal min={0.01} max={100} value={discBogoPct} onChange={(e) => setDiscBogoPct(e.target.value)} trailingAddon="%" />
                  </div>
                </div>
              ) : null}
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1">
                  <NumberInput
                    id="d-val"
                    label="Discount Value"
                    allowDecimal
                    min={0}
                    step={discType === "PERCENTAGE" ? 0.01 : 0.01}
                    value={discValueInput}
                    onChange={(e) => setDiscValueInput(e.target.value)}
                    leadingAddon={discType === "FLAT" ? currencySymbol : undefined}
                    trailingAddon={discType === "PERCENTAGE" ? "%" : undefined}
                  />
                </div>
              </div>
              <NumberInput
                id="d-min"
                label="Minimum Order Amount"
                allowDecimal
                min={0}
                step={1}
                value={discMinOrder}
                onChange={(e) => setDiscMinOrder(e.target.value)}
                leadingAddon={currencySymbol}
                helperText="Discount only applies when order subtotal is at or above this amount. Leave at 0 for no minimum."
              />
              {discType === "PERCENTAGE" ? (
                <NumberInput
                  id="d-cap"
                  label="Maximum Discount Cap"
                  allowDecimal
                  min={0}
                  step={1}
                  value={discCap}
                  onChange={(e) => setDiscCap(e.target.value)}
                  leadingAddon={currencySymbol}
                  helperText="Maximum rupee amount that can be discounted even if the percentage would be higher. Leave blank for no cap."
                />
              ) : null}
              <SelectInput id="d-apply" label="Applies To" value={discApply} onChange={setDiscApply} options={APPLY_OPTIONS} />
              <div className="space-y-2">
                <Label className="text-fg-white">Permission Level</Label>
                <div className="flex gap-3">
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", discPermission === "ANY" ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={discPermission === "ANY"} onChange={() => setDiscPermission("ANY")} />
                    <span className="text-sm text-fg-white">Any staff can apply</span>
                  </label>
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", discPermission === "MANAGER" ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={discPermission === "MANAGER"} onChange={() => setDiscPermission("MANAGER")} />
                    <span className="text-sm text-fg-white">Requires Manager or Admin</span>
                  </label>
                </div>
              </div>
              <div className="rounded-lg border border-bg-modal bg-bg-page/50 p-4">
                <p className="text-xs font-medium uppercase tracking-wide text-fg-muted">Live preview</p>
                <div className="mt-2">
                  <DiscountPreviewBlock
                    currencySymbol={currencySymbol}
                    discountType={discType}
                    valuePaise={valuePaisePreview}
                    minOrderPaise={minPaisePreview}
                    capPaise={capPaisePreview}
                  />
                </div>
              </div>
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setDiscModal(null)}>
                Cancel
              </Button>
              <Button type="button" className="flex-1 bg-accent hover:brightness-110" disabled={!discFormValid || discSaving} onClick={() => void saveDiscountModal()}>
                {discModal?.mode === "edit" ? "Save Changes" : "Create Discount"}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={coupModal !== null}
        onOpenChange={(o) => {
          if (!o) {
            setCoupModal(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] max-h-[90vh] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">
              {coupModal?.mode === "edit" ? `Edit Coupon — ${coupModal.row.code}` : "Create Coupon"}
            </Dialog.Title>
            <div className="mt-4 space-y-4">
              {coupModal?.mode === "edit" ? (
                <div>
                  <Label className="text-fg-white">Coupon Code</Label>
                  <code className="mt-1 block rounded-md bg-bg-modal px-2 py-2 font-mono text-fg-white">{coupModal.row.code}</code>
                  <p className="mt-1 text-xs text-fg-muted">Coupon codes cannot be changed after creation.</p>
                  <p className="mt-3 text-sm text-fg-muted">This coupon has been used {coupModal.row.times_used} times.</p>
                </div>
              ) : (
                <div>
                  <TextInput
                    id="c-code"
                    label="Coupon Code"
                    value={coupCode}
                    onChange={(e) => setCoupCode(e.target.value.toUpperCase())}
                    placeholder="e.g. WELCOME10, SUMMER25, STAFF50."
                  />
                  {coupCode.trim().length >= 2 ? (
                    <p className="mt-1 text-sm">
                      {codeCheck === "checking" ? (
                        <span className="text-fg-muted">Checking…</span>
                      ) : codeCheck === "ok" ? (
                        <span className="text-fg-green">✓ Code available</span>
                      ) : codeCheck === "taken" ? (
                        <span className="text-fg-red">This coupon code is already in use.</span>
                      ) : null}
                    </p>
                  ) : null}
                </div>
              )}
              <div className="space-y-2">
                <Label className="text-fg-white">Discount Type</Label>
                <div className="flex gap-3">
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", coupType === "FLAT" ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={coupType === "FLAT"} onChange={() => setCoupType("FLAT")} />
                    <span className="text-sm text-fg-white">Flat Amount</span>
                  </label>
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", coupType === "PERCENTAGE" ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={coupType === "PERCENTAGE"} onChange={() => setCoupType("PERCENTAGE")} />
                    <span className="text-sm text-fg-white">Percentage</span>
                  </label>
                </div>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1">
                  <NumberInput
                    id="c-val"
                    label="Discount Value"
                    allowDecimal
                    min={0}
                    step={0.01}
                    value={coupValueInput}
                    onChange={(e) => setCoupValueInput(e.target.value)}
                    leadingAddon={coupType === "FLAT" ? currencySymbol : undefined}
                    trailingAddon={coupType === "PERCENTAGE" ? "%" : undefined}
                  />
                </div>
              </div>
              <NumberInput
                id="c-min"
                label="Minimum Order Amount"
                allowDecimal
                min={0}
                step={1}
                value={coupMinOrder}
                onChange={(e) => setCoupMinOrder(e.target.value)}
                leadingAddon={currencySymbol}
                helperText="Discount only applies when order subtotal is at or above this amount. Leave at 0 for no minimum."
              />
              {coupType === "PERCENTAGE" ? (
                <NumberInput
                  id="c-cap"
                  label="Maximum Discount Cap"
                  allowDecimal
                  min={0}
                  step={1}
                  value={coupCap}
                  onChange={(e) => setCoupCap(e.target.value)}
                  leadingAddon={currencySymbol}
                  helperText="Maximum rupee amount that can be discounted. Leave blank for no cap."
                />
              ) : null}
              <div className="space-y-2">
                <Label className="text-fg-white">Usage Limit</Label>
                <div className="flex gap-3">
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", !coupLimited ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={!coupLimited} onChange={() => setCoupLimited(false)} />
                    <span className="text-sm text-fg-white">Unlimited</span>
                  </label>
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", coupLimited ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={coupLimited} onChange={() => setCoupLimited(true)} />
                    <span className="text-sm text-fg-white">Limited</span>
                  </label>
                </div>
                {coupLimited ? (
                  <NumberInput
                    id="c-max"
                    label="Maximum uses"
                    min={1}
                    step={1}
                    value={coupMaxUses}
                    onChange={(e) => setCoupMaxUses(e.target.value)}
                    helperText="Coupon will be automatically deactivated after this many uses."
                  />
                ) : null}
              </div>
              <div className="space-y-2">
                <Label className="text-fg-white">Per-customer limit</Label>
                <div className="flex gap-3">
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", !coupPerCustomerLimited ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={!coupPerCustomerLimited} onChange={() => setCoupPerCustomerLimited(false)} />
                    <span className="text-sm text-fg-white">No limit per customer</span>
                  </label>
                  <label className={cn("flex flex-1 cursor-pointer rounded-lg border p-3", coupPerCustomerLimited ? "border-accent bg-bg-modal/40" : "border-bg-modal")}>
                    <input type="radio" className="mt-1 mr-2 accent-accent" checked={coupPerCustomerLimited} onChange={() => setCoupPerCustomerLimited(true)} />
                    <span className="text-sm text-fg-white">Limited</span>
                  </label>
                </div>
                {coupPerCustomerLimited ? (
                  <NumberInput
                    id="c-per-customer-max"
                    label="Uses per customer"
                    min={1}
                    step={1}
                    value={coupPerCustomerLimit}
                    onChange={(e) => setCoupPerCustomerLimit(e.target.value)}
                    helperText="Requires a linked customer at billing."
                  />
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="c-vf" className="text-fg-white">
                    Valid From
                  </Label>
                  <DatePicker
                    id="c-vf"
                    value={coupValidFrom}
                    max={coupValidUntil || undefined}
                    onChange={setCoupValidFrom}
                    placeholder="No start date"
                    clearable
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="c-vu" className="text-fg-white">
                    Valid Until
                  </Label>
                  <DatePicker
                    id="c-vu"
                    value={coupValidUntil}
                    min={coupValidFrom || undefined}
                    onChange={setCoupValidUntil}
                    placeholder="No end date"
                    clearable
                  />
                </div>
              </div>
              <p className="text-xs text-fg-muted">
                Leave blank for no date restrictions. The coupon will be valid indefinitely. Dates use the outlet timezone ({timezone}).
              </p>
              <div className="rounded-lg border border-bg-modal bg-bg-page/50 p-4">
                <p className="text-xs font-medium uppercase tracking-wide text-fg-muted">Live preview</p>
                <div className="mt-2">
                  <DiscountPreviewBlock
                    currencySymbol={currencySymbol}
                    discountType={coupType}
                    valuePaise={
                      coupType === "FLAT" ? parseRupeeToPaise(coupValueInput) ?? 0 : parsePercentToStored(coupValueInput) ?? 0
                    }
                    minOrderPaise={parseRupeeToPaise(coupMinOrder) ?? 0}
                    capPaise={coupType === "PERCENTAGE" && coupCap.trim() ? parseRupeeToPaise(coupCap) : null}
                  />
                </div>
              </div>
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setCoupModal(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="flex-1 bg-accent hover:brightness-110"
                disabled={!coupFormValid || coupSaving}
                onClick={() => void saveCouponModal()}
              >
                {coupModal?.mode === "edit" ? "Save Changes" : "Create Coupon"}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmationModal
        open={discDelete !== null}
        title="Delete Discount"
        description="This discount will be permanently deleted. It will no longer be available in the billing screen."
        destructive
        onCancel={() => setDiscDelete(null)}
        onConfirm={() => void confirmDeleteDiscount()}
      />

      <ConfirmationModal
        open={coupDelete !== null}
        title="Delete Coupon"
        description="This coupon will be permanently deleted. It will no longer be accepted at billing. Historical receipts that used this coupon will not be affected."
        destructive
        onCancel={() => setCoupDelete(null)}
        onConfirm={() => void confirmDeleteCoupon()}
      />
    </>
  );
};
