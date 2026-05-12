import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Pencil, Plus, Search, Tag, Trash2, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { DatePicker } from "@renderer/components/ui/date-picker";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { NumberInput } from "@renderer/components/forms/NumberInput";
import { TextInput } from "@renderer/components/forms/TextInput";
import { ToggleSwitch } from "@renderer/components/forms/ToggleSwitch";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { formatMoney } from "@renderer/lib/format-money";
import { cn } from "@renderer/lib/utils";

type RuleMode = "TIME_BASED" | "DAY_BASED" | "COMBINED";
type AppliesTo = "ALL" | "CATEGORY" | "SPECIFIC";
type DiscountType = "PERCENTAGE" | "FLAT";
type ApplicationMode = "ONE_BILL" | "PER_LINE";

interface PromoRule {
  id: number;
  branch_id: string;
  name: string;
  rule_mode: RuleMode;
  applicable_days: string[];
  time_from: string | null;
  time_to: string | null;
  effective_from: string | null;
  effective_until: string | null;
  applies_to: AppliesTo;
  category_ids: number[];
  item_ids: number[];
  excluded_service_modes: string[];
  discount_type: DiscountType;
  discount_value: number;
  application_mode: ApplicationMode;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

interface PosVariant {
  id: number;
  name: string;
  price: number;
  has_recipe: boolean;
}

interface PosItem {
  id: number;
  name: string;
  is_taxable: boolean;
  show_in_menu: boolean;
  variants: PosVariant[];
  modifiers: { id: number; name: string; price: number }[];
}

interface PosCategory {
  id: number;
  name: string;
  sort_order: number;
  items: PosItem[];
}

interface PosDataPayload {
  categories: PosCategory[];
}

const DAY_CODES: { code: string; label: string }[] = [
  { code: "MON", label: "Mon" },
  { code: "TUE", label: "Tue" },
  { code: "WED", label: "Wed" },
  { code: "THU", label: "Thu" },
  { code: "FRI", label: "Fri" },
  { code: "SAT", label: "Sat" },
  { code: "SUN", label: "Sun" },
];

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTE_OPTIONS = ["00", "15", "30", "45"];

const SERVICE_MODES: { code: string; label: string }[] = [
  { code: "DINE_IN", label: "Dine-in" },
  { code: "TAKEAWAY", label: "Takeaway" },
  { code: "DELIVERY", label: "Delivery" },
];

const splitTime = (raw: string | null): { hour: string; minute: string } => {
  if (!raw || !/^\d{2}:\d{2}$/.test(raw)) return { hour: "12", minute: "00" };
  const [h, m] = raw.split(":");
  return { hour: h, minute: m };
};

const joinTime = (hour: string, minute: string): string => `${hour}:${minute}`;

const formatRuleSummary = (p: PromoRule): { time: string; applies: string; discount: string; mode: string } => {
  let time = "Every day";
  if (p.rule_mode === "TIME_BASED") {
    time = `${p.time_from ?? "00:00"} – ${p.time_to ?? "23:59"}`;
  } else if (p.rule_mode === "DAY_BASED") {
    time =
      p.applicable_days.length === 7 || p.applicable_days.length === 0
        ? "Every day"
        : p.applicable_days
            .map((d) => DAY_CODES.find((x) => x.code === d)?.label ?? d)
            .join(", ");
  } else {
    const days =
      p.applicable_days.length === 7 || p.applicable_days.length === 0
        ? "Every day"
        : p.applicable_days
            .map((d) => DAY_CODES.find((x) => x.code === d)?.label ?? d)
            .join(", ");
    time = `${days}, ${p.time_from ?? "00:00"} – ${p.time_to ?? "23:59"}`;
  }
  const applies =
    p.applies_to === "ALL"
      ? "All items"
      : p.applies_to === "CATEGORY"
        ? `${p.category_ids.length} categor${p.category_ids.length === 1 ? "y" : "ies"}`
        : `${p.item_ids.length} item${p.item_ids.length === 1 ? "" : "s"}`;
  const discount =
    p.discount_type === "PERCENTAGE"
      ? `${p.discount_value / 100}% off`
      : `${formatMoney("\u20B9", p.discount_value)} off`;
  const mode = p.application_mode === "ONE_BILL" ? "One bill discount" : "Per matching line";
  return { time, applies, discount, mode };
};

/**
 * Sprint 25 — admin-only Settings sub-section for promo rules. Time/day/effective-date
 * scoped automatic discounts that the right panel auto-applies (with cashier override)
 * during POS.
 */
export const PromoRulesSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "\u20B9");
  const { showSuccess, showError } = useToast();

  const [loading, setLoading] = useState(true);
  const [promos, setPromos] = useState<PromoRule[]>([]);
  const [posData, setPosData] = useState<PosDataPayload | null>(null);

  const [modal, setModal] = useState<{ mode: "add" } | { mode: "edit"; row: PromoRule } | null>(null);
  const [name, setName] = useState("");
  const [ruleMode, setRuleMode] = useState<RuleMode>("COMBINED");
  const [days, setDays] = useState<string[]>(["MON", "TUE", "WED", "THU", "FRI"]);
  const [startHour, setStartHour] = useState("15");
  const [startMin, setStartMin] = useState("00");
  const [endHour, setEndHour] = useState("18");
  const [endMin, setEndMin] = useState("00");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [effectiveUntil, setEffectiveUntil] = useState("");
  const [appliesTo, setAppliesTo] = useState<AppliesTo>("ALL");
  const [categoryIds, setCategoryIds] = useState<number[]>([]);
  const [itemIds, setItemIds] = useState<number[]>([]);
  const [excludedModes, setExcludedModes] = useState<string[]>([]);
  const [discountType, setDiscountType] = useState<DiscountType>("PERCENTAGE");
  const [discountValueText, setDiscountValueText] = useState("10");
  const [applicationMode, setApplicationMode] = useState<ApplicationMode>("ONE_BILL");
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PromoRule | null>(null);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");

  const load = useCallback(async (): Promise<void> => {
    if (!token) return;
    try {
      const [resPromos, resPos] = await Promise.all([
        apiGet<{ promos: PromoRule[] }>("/api/promos", token),
        apiGet<PosDataPayload>("/api/menu/pos-data", token),
      ]);
      setPromos(resPromos.promos ?? []);
      setPosData(resPos);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load promo rules.");
    }
  }, [token, showError]);

  useEffect(() => {
    let alive = true;
    void (async (): Promise<void> => {
      setLoading(true);
      await load();
      if (alive) setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [load]);

  const itemById = useMemo(() => {
    const map = new Map<number, { item: PosItem; categoryName: string }>();
    if (!posData) return map;
    for (const cat of posData.categories) {
      for (const item of cat.items) {
        map.set(item.id, { item, categoryName: cat.name });
      }
    }
    return map;
  }, [posData]);

  const openAdd = (): void => {
    setName("");
    setRuleMode("COMBINED");
    setDays(["MON", "TUE", "WED", "THU", "FRI"]);
    setStartHour("15");
    setStartMin("00");
    setEndHour("18");
    setEndMin("00");
    setEffectiveFrom("");
    setEffectiveUntil("");
    setAppliesTo("ALL");
    setCategoryIds([]);
    setItemIds([]);
    setExcludedModes([]);
    setDiscountType("PERCENTAGE");
    setDiscountValueText("10");
    setApplicationMode("ONE_BILL");
    setActive(true);
    setModal({ mode: "add" });
  };

  const openEdit = (row: PromoRule): void => {
    setName(row.name);
    setRuleMode(row.rule_mode);
    setDays(row.applicable_days);
    const sf = splitTime(row.time_from);
    const sl = splitTime(row.time_to);
    setStartHour(sf.hour);
    setStartMin(sf.minute);
    setEndHour(sl.hour);
    setEndMin(sl.minute);
    setEffectiveFrom(row.effective_from ?? "");
    setEffectiveUntil(row.effective_until ?? "");
    setAppliesTo(row.applies_to);
    setCategoryIds([...row.category_ids]);
    setItemIds([...row.item_ids]);
    setExcludedModes([...row.excluded_service_modes]);
    setDiscountType(row.discount_type);
    setDiscountValueText(
      row.discount_type === "PERCENTAGE" ? String(row.discount_value / 100) : String(row.discount_value / 100)
    );
    setApplicationMode(row.application_mode);
    setActive(row.is_active);
    setModal({ mode: "edit", row });
  };

  const toggleDay = (code: string): void => {
    setDays((prev) => (prev.includes(code) ? prev.filter((d) => d !== code) : [...prev, code]));
  };

  const toggleExcludedMode = (code: string): void => {
    setExcludedModes((prev) => (prev.includes(code) ? prev.filter((d) => d !== code) : [...prev, code]));
  };

  const toggleCategory = (id: number): void => {
    setCategoryIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const addItem = (id: number): void => {
    setItemIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setPickerOpen(false);
    setPickerQuery("");
  };

  const removeItem = (id: number): void => {
    setItemIds((prev) => prev.filter((x) => x !== id));
  };

  const filteredItems = useMemo(() => {
    if (!posData) return [];
    const q = pickerQuery.trim().toLowerCase();
    const out: { categoryName: string; item: PosItem }[] = [];
    for (const cat of posData.categories) {
      for (const item of cat.items) {
        if (itemIds.includes(item.id)) continue;
        const haystack = `${cat.name} ${item.name}`.toLowerCase();
        if (q && !haystack.includes(q)) continue;
        out.push({ categoryName: cat.name, item });
      }
    }
    return out.slice(0, 100);
  }, [posData, pickerQuery, itemIds]);

  const discountValueNum = Number.parseFloat(discountValueText);
  const formValid = useMemo(() => {
    if (!name.trim()) return false;
    if (ruleMode !== "TIME_BASED" && days.length === 0) return false;
    if (effectiveFrom && effectiveUntil && effectiveFrom > effectiveUntil) return false;
    if (!Number.isFinite(discountValueNum) || discountValueNum <= 0) return false;
    if (discountType === "PERCENTAGE" && discountValueNum > 100) return false;
    if (appliesTo === "CATEGORY" && categoryIds.length === 0) return false;
    if (appliesTo === "SPECIFIC" && itemIds.length === 0) return false;
    return true;
  }, [name, ruleMode, days, effectiveFrom, effectiveUntil, discountValueNum, discountType, appliesTo, categoryIds, itemIds]);

  const save = async (): Promise<void> => {
    if (!token || !formValid || !modal) return;
    setSaving(true);
    try {
      const discountValue =
        discountType === "PERCENTAGE"
          ? Math.round(discountValueNum * 100)
          : Math.round(discountValueNum * 100);
      const body = {
        name: name.trim(),
        rule_mode: ruleMode,
        applicable_days: ruleMode === "TIME_BASED" ? [] : days,
        time_from: ruleMode === "DAY_BASED" ? null : joinTime(startHour, startMin),
        time_to: ruleMode === "DAY_BASED" ? null : joinTime(endHour, endMin),
        effective_from: effectiveFrom || null,
        effective_until: effectiveUntil || null,
        applies_to: appliesTo,
        category_ids: appliesTo === "CATEGORY" ? categoryIds : [],
        item_ids: appliesTo === "SPECIFIC" ? itemIds : [],
        excluded_service_modes: excludedModes,
        discount_type: discountType,
        discount_value: discountValue,
        application_mode: applicationMode,
        is_active: active,
      };
      if (modal.mode === "add") {
        await apiPost<{ promo: PromoRule }>("/api/promos", body, token);
        showSuccess("Promo rule created.");
      } else {
        await apiPut<{ promo: PromoRule }>(`/api/promos/${modal.row.id}`, body, token);
        showSuccess("Promo rule updated.");
      }
      setModal(null);
      await load();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not save promo rule.");
    } finally {
      setSaving(false);
    }
  };

  const togglePromoActive = async (row: PromoRule): Promise<void> => {
    if (!token) return;
    try {
      const res = await apiPost<{ promo: PromoRule }>(`/api/promos/${row.id}/toggle`, {}, token);
      setPromos((prev) => prev.map((p) => (p.id === row.id ? res.promo : p)));
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update promo.");
    }
  };

  const confirmDelete = async (): Promise<void> => {
    if (!token || !pendingDelete) return;
    try {
      await apiDelete(`/api/promos/${pendingDelete.id}`, token);
      showSuccess("Promo rule deleted.");
      setPendingDelete(null);
      await load();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not delete promo.");
      setPendingDelete(null);
    }
  };

  if (loading) {
    return (
      <SettingsSectionShell
        title="Promo Rules"
        description="Schedule automatic discounts that staff and the POS apply on the order or bill."
      >
        <div className="space-y-4">
          <div className="h-32 animate-pulse rounded-xl bg-bg-modal" />
          <div className="h-48 animate-pulse rounded-xl bg-bg-modal" />
        </div>
      </SettingsSectionShell>
    );
  }

  return (
    <SettingsSectionShell
      title="Promo Rules"
      description="Schedule automatic discounts that staff and the POS apply on the order or bill."
    >
      <div className="mx-auto max-w-4xl space-y-6">
        <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-medium text-fg-yellow">Promo rules</h2>
              <p className="mt-1 text-sm text-fg-muted">
                Staff choose when to apply these on the order or bill.
              </p>
            </div>
            <Button type="button" className="bg-accent hover:brightness-110" onClick={openAdd}>
              <Plus className="mr-2 h-4 w-4" />
              Add Promo Rule
            </Button>
          </div>

          {promos.length === 0 ? (
            <div className="mt-8 flex flex-col items-center py-10 text-center">
              <Tag className="h-12 w-12 text-fg-muted" aria-hidden />
              <p className="mt-4 max-w-md text-sm text-fg-muted">
                No promo rules yet. Create your first rule to schedule an automatic discount.
              </p>
            </div>
          ) : (
            <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {promos.map((p) => {
                const summary = formatRuleSummary(p);
                return (
                  <li
                    key={p.id}
                    className={cn(
                      "flex flex-col gap-2 rounded-lg border bg-bg-page/40 p-4",
                      p.is_active ? "border-bg-modal" : "border-bg-modal/50 opacity-70"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-semibold text-fg-white">{p.name}</h3>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs font-semibold",
                          p.is_active
                            ? "bg-fg-green/15 text-fg-green"
                            : "bg-bg-modal text-fg-muted"
                        )}
                      >
                        {p.is_active ? "Active" : "Inactive"}
                      </span>
                    </div>
                    <p className="text-xs text-fg-muted">{summary.time}</p>
                    <p className="text-xs text-fg-muted">{summary.applies}</p>
                    <p className="text-sm font-medium text-fg-white">{summary.discount}</p>
                    <p className="text-[11px] text-fg-muted">
                      {p.application_mode === "ONE_BILL"
                        ? "Applies as one bill discount"
                        : "Applies per matching line"}
                    </p>
                    <div className="mt-auto flex items-center justify-between border-t border-bg-modal/60 pt-2">
                      <ToggleSwitch
                        id={`promo-active-${p.id}`}
                        label="Active"
                        checked={p.is_active}
                        onCheckedChange={() => void togglePromoActive(p)}
                      />
                      <div className="flex gap-1">
                        <Button type="button" variant="secondary" size="sm" onClick={() => openEdit(p)}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button type="button" variant="secondary" size="sm" onClick={() => setPendingDelete(p)}>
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
      </div>

      <Dialog.Root
        open={modal !== null}
        onOpenChange={(o) => {
          if (!o) {
            setModal(null);
            setPickerOpen(false);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] flex max-h-[92vh] w-[95vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-bg-modal bg-bg-modal shadow-xl focus:outline-none">
            <header className="flex items-start justify-between gap-3 border-b border-bg-modal/60 p-5">
              <Dialog.Title className="text-lg font-semibold text-fg-white">
                {modal?.mode === "edit" ? `Edit Promo Rule \u2014 ${modal.row.name}` : "Add Promo Rule"}
              </Dialog.Title>
              <Dialog.Close asChild>
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  aria-label="Close"
                  onClick={() => setModal(null)}
                >
                  <X className="h-4 w-4" />
                </Button>
              </Dialog.Close>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Rule Identity</h3>
                <div className="mt-3">
                  <TextInput
                    id="promo-name"
                    label="Name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Happy Hour, Weekday Lunch."
                  />
                </div>
              </section>

              <section className="mt-6 border-t border-bg-modal/60 pt-5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">When does this rule apply?</h3>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(["TIME_BASED", "DAY_BASED", "COMBINED"] as RuleMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setRuleMode(mode)}
                      className={cn(
                        "rounded-md border px-4 py-2 text-sm transition-colors",
                        ruleMode === mode
                          ? "border-accent bg-accent text-bg-page"
                          : "border-bg-modal bg-bg-card text-fg-muted hover:text-fg-white"
                      )}
                    >
                      {mode === "TIME_BASED" ? "Time-based" : mode === "DAY_BASED" ? "Day-based" : "Combined"}
                    </button>
                  ))}
                </div>

                {ruleMode !== "TIME_BASED" ? (
                  <div className="mt-4">
                    <Label className="text-fg-white">Days</Label>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {DAY_CODES.map((d) => {
                        const sel = days.includes(d.code);
                        return (
                          <button
                            key={d.code}
                            type="button"
                            onClick={() => toggleDay(d.code)}
                            className={cn(
                              "rounded-full border px-4 py-1.5 text-xs transition-colors",
                              sel
                                ? "border-accent bg-accent/20 text-accent"
                                : "border-bg-modal bg-bg-card text-fg-muted hover:text-fg-white"
                            )}
                          >
                            {d.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {ruleMode !== "DAY_BASED" ? (
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-fg-white">Start</Label>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <div>
                          <Label htmlFor="start-hour" className="text-xs text-fg-muted">
                            Hour
                          </Label>
                          <select
                            id="start-hour"
                            value={startHour}
                            onChange={(e) => setStartHour(e.target.value)}
                            className="mt-1 h-10 w-full rounded-md border border-bg-modal bg-bg-card px-3 text-sm text-fg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            {HOUR_OPTIONS.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <Label htmlFor="start-min" className="text-xs text-fg-muted">
                            Minute
                          </Label>
                          <select
                            id="start-min"
                            value={startMin}
                            onChange={(e) => setStartMin(e.target.value)}
                            className="mt-1 h-10 w-full rounded-md border border-bg-modal bg-bg-card px-3 text-sm text-fg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            {MINUTE_OPTIONS.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                    <div>
                      <Label className="text-fg-white">End</Label>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <div>
                          <Label htmlFor="end-hour" className="text-xs text-fg-muted">
                            Hour
                          </Label>
                          <select
                            id="end-hour"
                            value={endHour}
                            onChange={(e) => setEndHour(e.target.value)}
                            className="mt-1 h-10 w-full rounded-md border border-bg-modal bg-bg-card px-3 text-sm text-fg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            {HOUR_OPTIONS.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <Label htmlFor="end-min" className="text-xs text-fg-muted">
                            Minute
                          </Label>
                          <select
                            id="end-min"
                            value={endMin}
                            onChange={(e) => setEndMin(e.target.value)}
                            className="mt-1 h-10 w-full rounded-md border border-bg-modal bg-bg-card px-3 text-sm text-fg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            {MINUTE_OPTIONS.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}
              </section>

              <section className="mt-6 border-t border-bg-modal/60 pt-5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                  Effective Dates (optional)
                </h3>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="eff-from" className="text-fg-white">
                      From
                    </Label>
                    <div className="mt-1">
                      <DatePicker
                        id="eff-from"
                        value={effectiveFrom}
                        max={effectiveUntil || undefined}
                        onChange={setEffectiveFrom}
                        placeholder="No start date"
                        clearable
                      />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="eff-until" className="text-fg-white">
                      Until
                    </Label>
                    <div className="mt-1">
                      <DatePicker
                        id="eff-until"
                        value={effectiveUntil}
                        min={effectiveFrom || undefined}
                        onChange={setEffectiveUntil}
                        placeholder="No end date"
                        clearable
                      />
                    </div>
                  </div>
                </div>
              </section>

              <section className="mt-6 border-t border-bg-modal/60 pt-5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">What does it apply to?</h3>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(["ALL", "CATEGORY", "SPECIFIC"] as AppliesTo[]).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setAppliesTo(kind)}
                      className={cn(
                        "rounded-md border px-4 py-2 text-sm transition-colors",
                        appliesTo === kind
                          ? "border-accent bg-accent text-bg-page"
                          : "border-bg-modal bg-bg-card text-fg-muted hover:text-fg-white"
                      )}
                    >
                      {kind === "ALL" ? "All items" : kind === "CATEGORY" ? "By category" : "Specific items"}
                    </button>
                  ))}
                </div>

                {appliesTo === "CATEGORY" ? (
                  <div className="mt-4 max-h-60 overflow-y-auto rounded-md border border-bg-modal bg-bg-card p-2">
                    {posData?.categories.length ? (
                      posData.categories.map((cat) => {
                        const sel = categoryIds.includes(cat.id);
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => toggleCategory(cat.id)}
                            className={cn(
                              "flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm transition-colors",
                              sel ? "bg-accent/15 text-fg-white" : "text-fg-muted hover:bg-bg-modal/40 hover:text-fg-white"
                            )}
                          >
                            <span>{cat.name}</span>
                            {sel ? <span className="text-xs text-accent">Selected</span> : null}
                          </button>
                        );
                      })
                    ) : (
                      <p className="px-3 py-6 text-center text-sm text-fg-muted">No categories yet.</p>
                    )}
                  </div>
                ) : null}

                {appliesTo === "SPECIFIC" ? (
                  <div className="mt-4">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs text-fg-muted">
                        {itemIds.length} item{itemIds.length === 1 ? "" : "s"} selected
                      </p>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setPickerOpen(true);
                          setPickerQuery("");
                        }}
                      >
                        <Plus className="mr-1 h-3 w-3" />
                        Add Item
                      </Button>
                    </div>
                    <div className="mt-2 max-h-60 overflow-y-auto rounded-md border border-bg-modal bg-bg-card">
                      {itemIds.length === 0 ? (
                        <p className="px-3 py-6 text-center text-sm text-fg-muted">
                          No items selected. Click + Add Item to choose items.
                        </p>
                      ) : (
                        <ul className="divide-y divide-bg-modal/40">
                          {itemIds.map((id) => {
                            const found = itemById.get(id);
                            return (
                              <li
                                key={id}
                                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                              >
                                <div className="min-w-0">
                                  <p className="truncate font-medium text-fg-white">
                                    {found?.item.name ?? `Item #${id}`}
                                  </p>
                                  <p className="truncate text-xs text-fg-muted">{found?.categoryName ?? ""}</p>
                                </div>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="icon"
                                  aria-label="Remove item"
                                  onClick={() => removeItem(id)}
                                  className="h-7 w-7 shrink-0"
                                >
                                  <Trash2 className="h-3.5 w-3.5 text-fg-red" />
                                </Button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  </div>
                ) : null}
              </section>

              <section className="mt-6 border-t border-bg-modal/60 pt-5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                  Service Mode Restriction (optional)
                </h3>
                <p className="mt-1 text-xs text-fg-muted">
                  Click a mode to <span className="text-fg-red">exclude</span> it from this promotion. Modes left
                  unselected remain eligible.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {SERVICE_MODES.map((m) => {
                    const sel = excludedModes.includes(m.code);
                    return (
                      <button
                        key={m.code}
                        type="button"
                        onClick={() => toggleExcludedMode(m.code)}
                        className={cn(
                          "rounded-md border px-4 py-2 text-sm transition-colors",
                          sel
                            ? "border-fg-red bg-fg-red/10 text-fg-red"
                            : "border-bg-modal bg-bg-card text-fg-muted hover:text-fg-white"
                        )}
                      >
                        {sel ? "✕ " : ""}
                        {m.label}
                      </button>
                    );
                  })}
                </div>
                {excludedModes.length === SERVICE_MODES.length ? (
                  <p className="mt-2 text-xs font-medium text-fg-red">
                    All service modes are excluded — this promo will never apply. Deselect at least one mode for it to be eligible.
                  </p>
                ) : excludedModes.length > 0 ? (
                  <p className="mt-2 text-xs text-fg-muted">
                    Available on:{" "}
                    <span className="text-fg-white">
                      {SERVICE_MODES.filter((m) => !excludedModes.includes(m.code))
                        .map((m) => m.label)
                        .join(", ")}
                    </span>
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-fg-muted">Available on all service modes.</p>
                )}
              </section>

              <section className="mt-6 border-t border-bg-modal/60 pt-5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Discount</h3>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(["PERCENTAGE", "FLAT"] as DiscountType[]).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setDiscountType(kind)}
                      className={cn(
                        "rounded-md border px-4 py-2 text-sm transition-colors",
                        discountType === kind
                          ? "border-accent bg-accent text-bg-page"
                          : "border-bg-modal bg-bg-card text-fg-muted hover:text-fg-white"
                      )}
                    >
                      {kind === "PERCENTAGE" ? "Percentage" : "Flat amount"}
                    </button>
                  ))}
                </div>
                <div className="mt-3 max-w-xs">
                  <NumberInput
                    id="promo-value"
                    label="Value"
                    allowDecimal
                    min={0.01}
                    value={discountValueText}
                    onChange={(e) => setDiscountValueText(e.target.value)}
                    leadingAddon={discountType === "FLAT" ? currencySymbol : undefined}
                    trailingAddon={discountType === "PERCENTAGE" ? "%" : undefined}
                  />
                </div>
                <p className="mt-2 text-xs text-fg-muted">
                  {discountType === "PERCENTAGE"
                    ? `Customers save ${Number.isFinite(discountValueNum) ? discountValueNum : 0}% on eligible items.`
                    : `Customers save ${currencySymbol}${Number.isFinite(discountValueNum) ? discountValueNum : 0} on eligible items.`}
                </p>
              </section>

              <section className="mt-6 border-t border-bg-modal/60 pt-5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">How it applies</h3>
                <p className="mt-1 text-xs text-fg-muted">
                  Choose whether staff get one discount row on the bill for all eligible items, or a separate
                  discount on every matching line.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(["ONE_BILL", "PER_LINE"] as ApplicationMode[]).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setApplicationMode(kind)}
                      className={cn(
                        "rounded-md border px-4 py-2 text-sm transition-colors",
                        applicationMode === kind
                          ? "border-accent bg-accent text-bg-page"
                          : "border-bg-modal bg-bg-card text-fg-muted hover:text-fg-white"
                      )}
                    >
                      {kind === "ONE_BILL" ? "One bill discount" : "Per matching line"}
                    </button>
                  ))}
                </div>
              </section>

              <section className="mt-6 border-t border-bg-modal/60 pt-5">
                <ToggleSwitch
                  id="promo-active-modal"
                  label="Active"
                  checked={active}
                  onCheckedChange={setActive}
                />
                <p className="mt-1 pl-12 text-xs text-fg-muted">
                  Inactive rules never auto-apply, but can be re-enabled later without losing settings.
                </p>
              </section>
            </div>

            <footer className="flex items-center justify-end gap-2 border-t border-bg-modal/60 p-5">
              <Button type="button" variant="secondary" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-accent text-bg-page hover:brightness-110"
                disabled={!formValid || saving}
                onClick={() => void save()}
              >
                {saving ? "Saving\u2026" : modal?.mode === "edit" ? "Save Changes" : "Create"}
              </Button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={pickerOpen}
        onOpenChange={(o) => {
          if (!o) {
            setPickerOpen(false);
            setPickerQuery("");
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/40" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[100] max-h-[80vh] w-full max-w-md -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-lg border border-bg-modal bg-bg-card shadow-xl focus:outline-none">
            <div className="border-b border-bg-modal p-4">
              <Dialog.Title className="text-base font-semibold text-fg-white">Add Item to Promo</Dialog.Title>
              <div className="mt-3 flex items-center gap-2 rounded-md border border-bg-modal bg-bg-page px-3 py-1.5">
                <Search className="h-4 w-4 text-fg-muted" aria-hidden />
                <Input
                  autoFocus
                  className="h-7 border-0 bg-transparent p-0 text-sm focus-visible:ring-0"
                  placeholder="Search by item or category\u2026"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                />
              </div>
            </div>
            <div className="max-h-[60vh] overflow-y-auto p-2">
              {filteredItems.length === 0 ? (
                <p className="px-3 py-6 text-center text-sm text-fg-muted">
                  {posData ? "No items match. Try a different search." : "Loading menu\u2026"}
                </p>
              ) : (
                <ul className="space-y-1">
                  {filteredItems.map((row) => (
                    <li key={row.item.id}>
                      <button
                        type="button"
                        onClick={() => addItem(row.item.id)}
                        className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-bg-modal"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-fg-white">{row.item.name}</p>
                          <p className="text-xs text-fg-muted">{row.categoryName}</p>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmationModal
        open={pendingDelete !== null}
        title="Delete promo rule"
        description={
          pendingDelete
            ? `Delete "${pendingDelete.name}"? This cannot be undone.`
            : ""
        }
        destructive
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
    </SettingsSectionShell>
  );
};
