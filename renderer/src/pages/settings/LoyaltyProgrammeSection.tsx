import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Coins, Minus, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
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

interface LoyaltyConfig {
  branch_id: string;
  is_enabled: boolean;
  earn_points: number;
  earn_per_amount: number;
  updated_at: string | null;
}

interface DealItem {
  id?: number;
  variant_id: number;
  variant_name: string;
  item_name: string;
  quantity: number;
  current_price_paise: number;
}

interface Deal {
  id: number;
  branch_id: string;
  name: string;
  description: string | null;
  points_required: number;
  is_active: boolean;
  items: DealItem[];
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

/**
 * Sprint 24 (revision) — admin-only Settings sub-section for the new loyalty programme.
 *
 * Two cards stacked vertically:
 *   1. Programme Configuration — enable toggle + earn-rate inputs.
 *   2. Loyalty Deals — grid of redemption deals with create/edit/delete/toggle.
 *
 * The variant picker for deal items reuses `/api/menu/pos-data` (the same payload the POS
 * uses) so admins see the exact menu their cashiers see.
 */
export const LoyaltyProgrammeSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const { showSuccess, showError } = useToast();

  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<LoyaltyConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [earnPoints, setEarnPoints] = useState("1");
  const [earnPerRupees, setEarnPerRupees] = useState("10");
  const [savingConfig, setSavingConfig] = useState(false);

  const [deals, setDeals] = useState<Deal[]>([]);
  const [dealModal, setDealModal] = useState<{ mode: "add" } | { mode: "edit"; row: Deal } | null>(null);
  const [dealName, setDealName] = useState("");
  const [dealDescription, setDealDescription] = useState("");
  const [dealPoints, setDealPoints] = useState("100");
  const [dealItems, setDealItems] = useState<DealItem[]>([]);
  const [dealActive, setDealActive] = useState(true);
  const [dealSaving, setDealSaving] = useState(false);
  const [dealDelete, setDealDelete] = useState<Deal | null>(null);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [posData, setPosData] = useState<PosDataPayload | null>(null);

  const loadConfig = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const cfg = await apiGet<LoyaltyConfig>("/api/settings/loyalty-config", token);
      setConfig(cfg);
      setEnabled(Boolean(cfg.is_enabled));
      setEarnPoints(String(cfg.earn_points));
      setEarnPerRupees(String(cfg.earn_per_amount / 100));
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load loyalty configuration.");
    }
  }, [token, showError]);

  const loadDeals = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const res = await apiGet<{ deals: Deal[] }>("/api/loyalty/deals", token);
      setDeals(res.deals ?? []);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load loyalty deals.");
    }
  }, [token, showError]);

  const loadPosData = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const res = await apiGet<PosDataPayload>("/api/menu/pos-data", token);
      setPosData(res);
    } catch {
      // Loading the menu is best-effort — the deal modal can still open and show an
      // empty state when the menu can't be fetched.
    }
  }, [token]);

  useEffect(() => {
    let alive = true;
    void (async (): Promise<void> => {
      setLoading(true);
      await Promise.all([loadConfig(), loadDeals(), loadPosData()]);
      if (alive) setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [loadConfig, loadDeals, loadPosData]);

  const earnPointsNum = Number.parseInt(earnPoints, 10);
  const earnPerRupeesNum = Number.parseFloat(earnPerRupees);
  const earnRateValid =
    Number.isInteger(earnPointsNum) && earnPointsNum > 0 && Number.isFinite(earnPerRupeesNum) && earnPerRupeesNum > 0;

  const exampleOrderRupees = 500;
  const examplePoints = useMemo(() => {
    if (!earnRateValid) return null;
    return Math.floor((exampleOrderRupees / earnPerRupeesNum) * earnPointsNum);
  }, [earnRateValid, earnPointsNum, earnPerRupeesNum]);

  const saveConfig = async (): Promise<void> => {
    if (!token || !earnRateValid) {
      return;
    }
    setSavingConfig(true);
    try {
      const updated = await apiPut<LoyaltyConfig>(
        "/api/settings/loyalty-config",
        {
          is_enabled: enabled,
          earn_points: earnPointsNum,
          earn_per_amount: Math.round(earnPerRupeesNum * 100),
        },
        token
      );
      setConfig(updated);
      showSuccess("Loyalty configuration saved.");
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not save loyalty configuration.");
    } finally {
      setSavingConfig(false);
    }
  };

  const openAddDeal = (): void => {
    setDealName("");
    setDealDescription("");
    setDealPoints("100");
    setDealItems([]);
    setDealActive(true);
    setDealModal({ mode: "add" });
  };

  const openEditDeal = (row: Deal): void => {
    setDealName(row.name);
    setDealDescription(row.description ?? "");
    setDealPoints(String(row.points_required));
    setDealItems(row.items.map((it) => ({ ...it })));
    setDealActive(row.is_active);
    setDealModal({ mode: "edit", row });
  };

  const dealFormValid =
    dealName.trim().length > 0 &&
    Number.isInteger(Number.parseInt(dealPoints, 10)) &&
    Number.parseInt(dealPoints, 10) >= 1 &&
    dealItems.length > 0;

  const dealValuePaise = useMemo(
    () => dealItems.reduce((s, it) => s + it.current_price_paise * it.quantity, 0),
    [dealItems]
  );

  const saveDeal = async (): Promise<void> => {
    if (!token || !dealFormValid || !dealModal) {
      return;
    }
    setDealSaving(true);
    try {
      const body = {
        name: dealName.trim(),
        description: dealDescription.trim() || null,
        points_required: Number.parseInt(dealPoints, 10),
        is_active: dealActive,
        items: dealItems.map((it) => ({ variant_id: it.variant_id, quantity: it.quantity })),
      };
      if (dealModal.mode === "add") {
        await apiPost<{ deal: Deal }>("/api/loyalty/deals", body, token);
        showSuccess("Loyalty deal created.");
      } else {
        await apiPut<{ deal: Deal }>(`/api/loyalty/deals/${dealModal.row.id}`, body, token);
        showSuccess("Loyalty deal updated.");
      }
      setDealModal(null);
      await loadDeals();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not save deal.");
    } finally {
      setDealSaving(false);
    }
  };

  const toggleDealActive = async (row: Deal): Promise<void> => {
    if (!token) return;
    try {
      const res = await apiPost<{ deal: Deal }>(`/api/loyalty/deals/${row.id}/toggle`, {}, token);
      setDeals((prev) => prev.map((d) => (d.id === row.id ? res.deal : d)));
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update deal.");
    }
  };

  const confirmDeleteDeal = async (): Promise<void> => {
    if (!token || !dealDelete) return;
    try {
      const res = await apiDelete<{ outcome: "deleted" | "disabled" }>(`/api/loyalty/deals/${dealDelete.id}`, token);
      if (res.outcome === "disabled") {
        showSuccess("This deal has been used in past orders and cannot be deleted. It has been deactivated instead.");
      } else {
        showSuccess("Loyalty deal deleted.");
      }
      setDealDelete(null);
      await loadDeals();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not delete deal.");
      setDealDelete(null);
    }
  };

  const variantById = useMemo(() => {
    const map = new Map<number, { variant: PosVariant; itemName: string }>();
    if (!posData) return map;
    for (const cat of posData.categories) {
      for (const item of cat.items) {
        for (const v of item.variants) {
          map.set(v.id, { variant: v, itemName: item.name });
        }
      }
    }
    return map;
  }, [posData]);

  const filteredVariants = useMemo(() => {
    if (!posData) return [];
    const q = pickerQuery.trim().toLowerCase();
    const out: { categoryName: string; itemName: string; variant: PosVariant }[] = [];
    // We no longer hide variants that are already in the deal — selecting one again
    // increments its quantity rather than rejecting the click. That keeps the
    // picker behaviour consistent with the POS canvas.
    for (const cat of posData.categories) {
      for (const item of cat.items) {
        for (const v of item.variants) {
          const haystack = `${cat.name} ${item.name} ${v.name}`.toLowerCase();
          if (q && !haystack.includes(q)) continue;
          out.push({ categoryName: cat.name, itemName: item.name, variant: v });
        }
      }
    }
    return out.slice(0, 100);
  }, [posData, pickerQuery]);

  const addVariantToDeal = (variantId: number): void => {
    const found = variantById.get(variantId);
    if (!found) return;
    setDealItems((prev) => {
      // If the variant is already in the deal, bump its quantity by 1 instead of
      // adding a duplicate row. This matches the rest of the app's "add same item
      // again" behaviour (e.g. POS line items).
      const existing = prev.find((x) => x.variant_id === variantId);
      if (existing) {
        return prev.map((x) =>
          x.variant_id === variantId ? { ...x, quantity: x.quantity + 1 } : x
        );
      }
      return [
        ...prev,
        {
          variant_id: variantId,
          variant_name: found.variant.name,
          item_name: found.itemName,
          quantity: 1,
          current_price_paise: found.variant.price,
        },
      ];
    });
    setPickerOpen(false);
    setPickerQuery("");
  };

  const incrementDealItem = (variantId: number): void => {
    setDealItems((prev) =>
      prev.map((x) => (x.variant_id === variantId ? { ...x, quantity: x.quantity + 1 } : x))
    );
  };

  const decrementDealItem = (variantId: number): void => {
    setDealItems((prev) =>
      prev.map((x) =>
        x.variant_id === variantId && x.quantity > 1 ? { ...x, quantity: x.quantity - 1 } : x
      )
    );
  };

  const removeDealItem = (variantId: number): void => {
    setDealItems((prev) => prev.filter((x) => x.variant_id !== variantId));
  };

  if (loading) {
    return (
      <SettingsSectionShell
        title="Loyalty Programme"
        description="Reward returning customers with points and free deals."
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
      title="Loyalty Programme"
      description="Reward returning customers with points they can redeem for free deals you configure."
    >
      <div className="mx-auto max-w-3xl space-y-8">
        <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
          <h2 className="text-lg font-medium text-fg-white">Programme Configuration</h2>
          <p className="mt-1 text-sm text-fg-muted">
            Toggle the loyalty programme on or off and set the earning rate. When off, no
            loyalty UI appears at billing or in the orders panel.
          </p>

          <div className="mt-5 space-y-5">
            <ToggleSwitch
              id="loyalty-enabled"
              label="Enable Loyalty Programme"
              checked={enabled}
              onCheckedChange={setEnabled}
            />

            <div>
              <Label className="text-fg-white">Points Earning Rate</Label>
              <div className="mt-2 flex flex-wrap items-end gap-3 text-sm text-fg-white">
                <span>Earn</span>
                <div className="w-24">
                  <NumberInput
                    id="earn-points"
                    label=""
                    min={1}
                    step={1}
                    value={earnPoints}
                    onChange={(e) => setEarnPoints(e.target.value)}
                    disabled={!enabled}
                  />
                </div>
                <span>points for every</span>
                <div className="w-32">
                  <NumberInput
                    id="earn-per"
                    label=""
                    allowDecimal
                    min={1}
                    step={1}
                    value={earnPerRupees}
                    onChange={(e) => setEarnPerRupees(e.target.value)}
                    leadingAddon={currencySymbol}
                    disabled={!enabled}
                  />
                </div>
                <span>spent.</span>
              </div>
              <p className="mt-2 text-xs text-fg-muted">
                Example: 1 point per {currencySymbol}10 means a {currencySymbol}500 order earns 50 points.
                {examplePoints != null ? (
                  <>
                    {" "}
                    With your current rate, a {currencySymbol}
                    {exampleOrderRupees} order would earn{" "}
                    <span className="font-medium text-fg-white">{examplePoints} pts</span>.
                  </>
                ) : null}
              </p>
            </div>

            <Button
              type="button"
              className="bg-accent hover:brightness-110"
              disabled={!earnRateValid || savingConfig}
              onClick={() => void saveConfig()}
            >
              {savingConfig ? "Saving…" : "Save Configuration"}
            </Button>
            {config?.updated_at ? (
              <p className="text-xs text-fg-muted">Last saved: {new Date(config.updated_at).toLocaleString()}</p>
            ) : null}
          </div>
        </section>

        <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-medium text-fg-yellow">Loyalty Deals</h2>
              <p className="mt-1 text-sm text-fg-muted">
                Configure the rewards customers can redeem with their points. Each deal locks
                in one or more menu items at zero price.
              </p>
            </div>
            <Button type="button" className="bg-accent hover:brightness-110" onClick={openAddDeal} disabled={!enabled}>
              <Plus className="mr-2 h-4 w-4" />
              Add Deal
            </Button>
          </div>
          {!enabled ? (
            <p className="mt-3 rounded-md border border-fg-yellow/40 bg-fg-yellow/5 p-3 text-xs text-fg-yellow">
              Loyalty programme is currently disabled. Enable it above to create or apply deals.
            </p>
          ) : null}

          {deals.length === 0 ? (
            <div className="mt-8 flex flex-col items-center py-10 text-center">
              <Coins className="h-12 w-12 text-fg-muted" aria-hidden />
              <p className="mt-4 max-w-md text-sm text-fg-muted">
                No loyalty deals yet. Create your first deal to give customers something to redeem
                their points for.
              </p>
            </div>
          ) : (
            <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {deals.map((d) => (
                <li
                  key={d.id}
                  className={cn(
                    "flex flex-col gap-3 rounded-lg border bg-bg-page/40 p-4",
                    d.is_active ? "border-bg-modal" : "border-bg-modal/50 opacity-70"
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold text-fg-white">{d.name}</h3>
                    <span className="rounded-full bg-accent/20 px-2 py-0.5 text-xs font-semibold text-accent">
                      {d.points_required} pts
                    </span>
                  </div>
                  {d.description ? <p className="text-xs text-fg-muted">{d.description}</p> : null}
                  <ul className="space-y-1 text-xs text-fg-muted">
                    {d.items.map((it) => (
                      <li key={it.id ?? it.variant_id} className="flex justify-between gap-2">
                        <span>
                          {it.item_name}
                          {it.variant_name ? ` — ${it.variant_name}` : ""}
                        </span>
                        <span>×{it.quantity}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-auto flex items-center justify-between border-t border-bg-modal/60 pt-2">
                    <ToggleSwitch
                      id={`deal-active-${d.id}`}
                      label="Active"
                      checked={d.is_active}
                      onCheckedChange={() => void toggleDealActive(d)}
                    />
                    <div className="flex gap-1">
                      <Button type="button" variant="secondary" size="sm" onClick={() => openEditDeal(d)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button type="button" variant="secondary" size="sm" onClick={() => setDealDelete(d)}>
                        <Trash2 className="h-4 w-4 text-fg-red" />
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <Dialog.Root
        open={dealModal !== null}
        onOpenChange={(o) => {
          if (!o) {
            setDealModal(null);
            setPickerOpen(false);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content
            className="fixed left-1/2 top-1/2 z-[80] flex max-h-[90vh] w-[95vw] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-bg-modal bg-bg-modal shadow-xl focus:outline-none"
          >
            <header className="flex items-start justify-between gap-3 border-b border-bg-modal/60 p-5">
              <div>
                <Dialog.Title className="text-lg font-semibold text-fg-white">
                  {dealModal?.mode === "edit" ? `Edit Deal — ${dealModal.row.name}` : "Add Loyalty Deal"}
                </Dialog.Title>
                <p className="mt-1 text-xs text-fg-muted">
                  Configure the reward customers can redeem with their loyalty points.
                </p>
              </div>
              <Dialog.Close asChild>
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  aria-label="Close"
                  onClick={() => setDealModal(null)}
                >
                  <X className="h-4 w-4" />
                </Button>
              </Dialog.Close>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <div className="grid gap-5 sm:grid-cols-2">
                <div className="space-y-4">
                  <TextInput
                    id="deal-name"
                    label="Deal Name"
                    value={dealName}
                    onChange={(e) => setDealName(e.target.value)}
                    placeholder="e.g. Free Soft Drink, Birthday Combo."
                  />
                  <NumberInput
                    id="deal-points"
                    label="Points Required"
                    min={1}
                    step={1}
                    value={dealPoints}
                    onChange={(e) => setDealPoints(e.target.value)}
                    helperText="Customers must have at least this many points to unlock this deal. Points are deducted when the deal is redeemed."
                  />
                </div>
                <div className="space-y-4">
                  <TextInput
                    id="deal-desc"
                    label="Cashier Note (optional)"
                    value={dealDescription}
                    onChange={(e) => setDealDescription(e.target.value)}
                    placeholder="Short note visible to cashier at billing."
                  />
                  <div className="rounded-md border border-bg-modal bg-bg-page/40 px-4 py-3">
                    <ToggleSwitch
                      id="deal-active"
                      label="Active"
                      checked={dealActive}
                      onCheckedChange={setDealActive}
                    />
                    <p className="mt-1 pl-12 text-xs text-fg-muted">
                      Controls whether this deal appears at billing.
                    </p>
                  </div>
                </div>
              </div>

              <section className="mt-6">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-fg-yellow">Deal Items</h3>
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

                <div className="mt-3 max-h-[280px] overflow-y-auto rounded-md border border-bg-modal/60 bg-bg-page/30">
                  {dealItems.length === 0 ? (
                    <p className="px-4 py-8 text-center text-xs text-fg-muted">
                      No items added yet. Click + Add Item to add menu items to this deal.
                    </p>
                  ) : (
                    <ul className="divide-y divide-bg-modal/40">
                      {dealItems.map((it) => (
                        <li
                          key={it.variant_id}
                          className="flex items-center gap-3 px-3 py-2 text-sm"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium text-fg-white">{it.item_name}</p>
                            <p className="truncate text-xs text-fg-muted">{it.variant_name}</p>
                          </div>
                          <span className="hidden shrink-0 text-xs text-fg-muted sm:inline">
                            {formatMoney(currencySymbol, it.current_price_paise)} each
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              type="button"
                              variant="secondary"
                              size="icon"
                              aria-label="Decrease quantity"
                              disabled={it.quantity <= 1}
                              onClick={() => decrementDealItem(it.variant_id)}
                              className="h-7 w-7"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </Button>
                            <span
                              className="inline-flex h-7 w-8 items-center justify-center rounded border border-bg-modal bg-bg-page text-sm font-medium text-fg-white"
                              aria-label={`Quantity ${it.quantity}`}
                            >
                              {it.quantity}
                            </span>
                            <Button
                              type="button"
                              variant="secondary"
                              size="icon"
                              aria-label="Increase quantity"
                              onClick={() => incrementDealItem(it.variant_id)}
                              className="h-7 w-7"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                          <Button
                            type="button"
                            variant="secondary"
                            size="icon"
                            aria-label="Remove item"
                            onClick={() => removeDealItem(it.variant_id)}
                            className="h-7 w-7 shrink-0"
                          >
                            <Trash2 className="h-3.5 w-3.5 text-fg-red" />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {dealItems.length > 0 ? (
                  <div className="mt-2 text-right">
                    <p className="text-xs text-fg-muted">
                      Deal value:{" "}
                      <span className="font-medium text-fg-white">
                        {formatMoney(currencySymbol, dealValuePaise)}
                      </span>
                    </p>
                    <p className="text-[11px] text-fg-muted/80">
                      Informational only — items are given free to customer.
                    </p>
                  </div>
                ) : null}
              </section>
            </div>

            <footer className="flex items-center justify-between gap-2 border-t border-bg-modal/60 p-5">
              <Button type="button" variant="secondary" onClick={() => setDealModal(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-accent text-bg-page hover:brightness-110"
                disabled={!dealFormValid || dealSaving}
                onClick={() => void saveDeal()}
              >
                {dealSaving
                  ? "Saving…"
                  : dealModal?.mode === "edit"
                    ? "Save Changes"
                    : "Create Deal"}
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
              <Dialog.Title className="text-base font-semibold text-fg-white">Add Item to Deal</Dialog.Title>
              <div className="mt-3 flex items-center gap-2 rounded-md border border-bg-modal bg-bg-page px-3 py-1.5">
                <Search className="h-4 w-4 text-fg-muted" aria-hidden />
                <Input
                  autoFocus
                  className="h-7 border-0 bg-transparent p-0 text-sm focus-visible:ring-0"
                  placeholder="Search by item or variant…"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                />
              </div>
            </div>
            <div className="max-h-[60vh] overflow-y-auto p-2">
              {filteredVariants.length === 0 ? (
                <p className="px-3 py-6 text-center text-sm text-fg-muted">
                  {posData ? "No items match. Try a different search." : "Loading menu…"}
                </p>
              ) : (
                <ul className="space-y-1">
                  {filteredVariants.map((row) => (
                    <li key={row.variant.id}>
                      <button
                        type="button"
                        onClick={() => addVariantToDeal(row.variant.id)}
                        className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-bg-modal"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-fg-white">
                            {row.itemName}
                            <span className="ml-2 text-fg-muted">{row.variant.name}</span>
                          </p>
                          <p className="text-xs text-fg-muted">{row.categoryName}</p>
                        </div>
                        <span className="shrink-0 text-fg-muted">
                          {formatMoney(currencySymbol, row.variant.price)}
                        </span>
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
        open={dealDelete !== null}
        title={`Delete Deal — ${dealDelete?.name ?? ""}`}
        description="This deal will be permanently removed. If it has been used in past orders, it will instead be deactivated to preserve receipt history."
        destructive
        onCancel={() => setDealDelete(null)}
        onConfirm={() => void confirmDeleteDeal()}
      />
    </SettingsSectionShell>
  );
};
