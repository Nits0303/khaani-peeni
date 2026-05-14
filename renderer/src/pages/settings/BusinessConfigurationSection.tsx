import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { NumberInput } from "@renderer/components/forms/NumberInput";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { KitchenManagementSection } from "@renderer/pages/settings/KitchenManagementSection";
import { Label } from "@renderer/components/ui/label";
import { apiGet, apiPut } from "@renderer/lib/api";
import { OUTLET_TYPE_OPTIONS } from "@renderer/lib/outlet-options";
import { useToast } from "@renderer/hooks/useToast";
import type { OutletApiPayload } from "@renderer/stores/settings-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useAuthStore } from "@renderer/stores/auth-store";
import { cn } from "@renderer/lib/utils";

const typesSignature = (types: string[]): string => [...types].sort().join(",");

export const BusinessConfigurationSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const applyFromApi = useSettingsStore((s) => s.applyFromApi);
  const { showSuccess, showError } = useToast();

  const [loading, setLoading] = useState(true);
  const [dailyDisplay, setDailyDisplay] = useState("");
  const [businessTypes, setBusinessTypes] = useState<string[]>(["DINE_IN"]);
  const [baselineDailyPaise, setBaselineDailyPaise] = useState<number | null>(null);
  const [baselineBusinessTypes, setBaselineBusinessTypes] = useState<string[]>(["DINE_IN"]);
  const [typeModalOpen, setTypeModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async (): Promise<void> => {
      if (!token) {
        return;
      }
      setLoading(true);
      try {
        const data = await apiGet<OutletApiPayload>("/api/settings/outlet", token);
        if (cancelled) {
          return;
        }
        applyFromApi(data);
        const types =
          Array.isArray(data.businessTypes) && data.businessTypes.length > 0
            ? data.businessTypes
            : data.businessType
              ? [data.businessType]
              : ["DINE_IN"];
        setBusinessTypes(types);
        setBaselineBusinessTypes(types);
        const base = data.dailySalesTarget === null || data.dailySalesTarget === 0 ? null : data.dailySalesTarget;
        setBaselineDailyPaise(base);
        if (base === null) {
          setDailyDisplay("");
        } else {
          setDailyDisplay(String(base / 100));
        }
      } catch {
        if (!cancelled) {
          showError("Failed to load settings. Please try again.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [token, showError, applyFromApi]);

  const parseDailyPaise = (): number | null => {
    const t = dailyDisplay.trim();
    if (t === "") {
      return null;
    }
    const n = Number.parseFloat(t);
    if (!Number.isFinite(n) || n < 0) {
      return -1;
    }
    if (n === 0) {
      return null;
    }
    return Math.round(n * 100);
  };

  const dailyPaise = parseDailyPaise();
  const dailyInvalid = dailyPaise === -1;

  const normalizeTarget = (v: number | null): number | null =>
    v === null || v === 0 ? null : v;

  const dailyChanged =
    !dailyInvalid && normalizeTarget(dailyPaise) !== normalizeTarget(baselineDailyPaise);
  const typeChanged = typesSignature(businessTypes) !== typesSignature(baselineBusinessTypes);
  const dirty = dailyChanged || typeChanged;

  const toggleOutletType = (value: string): void => {
    setBusinessTypes((prev) => {
      const has = prev.includes(value);
      if (has) {
        if (prev.length <= 1) {
          showError("Select at least one outlet type.");
          return prev;
        }
        return prev.filter((v) => v !== value);
      }
      return [...prev, value];
    });
  };

  const runSave = async (): Promise<void> => {
    if (!token || dailyInvalid || businessTypes.length === 0) {
      return;
    }
    setSaving(true);
    const body: Record<string, unknown> = {};
    if (typeChanged) {
      body.businessTypes = businessTypes;
    }
    if (dailyChanged) {
      body.dailySalesTarget = dailyPaise === null ? null : dailyPaise;
    }
    try {
      const data = await apiPut<OutletApiPayload>("/api/settings/outlet", body, token);
      applyFromApi(data);
      const nextTypes =
        Array.isArray(data.businessTypes) && data.businessTypes.length > 0
          ? data.businessTypes
          : data.businessType
            ? [data.businessType]
            : ["DINE_IN"];
      setBaselineBusinessTypes(nextTypes);
      const nextBase = data.dailySalesTarget === null || data.dailySalesTarget === 0 ? null : data.dailySalesTarget;
      setBaselineDailyPaise(nextBase);
      if (nextBase === null) {
        setDailyDisplay("");
      } else {
        setDailyDisplay(String(nextBase / 100));
      }
      showSuccess("Business configuration updated successfully.");
    } catch {
      showError("Failed to save changes. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const onSaveClick = (): void => {
    if (!dirty || dailyInvalid || businessTypes.length === 0) {
      return;
    }
    if (typeChanged) {
      setTypeModalOpen(true);
      return;
    }
    void runSave();
  };

  return (
    <SettingsSectionShell
      title="Business Configuration"
      description="Operational defaults and dashboard indicators for this outlet."
    >
      {loading ? (
        <div className="space-y-4">
          <div className="h-4 w-48 animate-pulse rounded bg-bg-modal" />
          <div className="h-10 w-full max-w-md animate-pulse rounded bg-bg-modal" />
          <div className="h-10 w-full max-w-md animate-pulse rounded bg-bg-modal" />
        </div>
      ) : (
        <div className="max-w-md space-y-6">
          <NumberInput
            id="biz-daily-target"
            label="Daily Sales Target"
            allowDecimal
            min={0}
            leadingAddon={currencySymbol}
            value={dailyDisplay}
            onChange={(e) => setDailyDisplay(e.target.value)}
            helperText="Used to display the green/red sales indicator on the Dashboard. Leave blank to disable."
          />
          {dailyInvalid ? <p className="text-sm text-fg-red">Enter a valid non-negative amount.</p> : null}

          <div className="space-y-2">
            <Label className="text-fg-white">Outlet types</Label>
            <p className="text-xs text-fg-muted">Select all modes that apply. At least one is required.</p>
            <ul className="space-y-3 rounded-md border border-bg-modal bg-bg-card p-3">
              {OUTLET_TYPE_OPTIONS.map((opt) => {
                const checked = businessTypes.includes(opt.value);
                return (
                  <li key={opt.value}>
                    <label
                      className={cn(
                        "flex cursor-pointer gap-3 rounded-md p-2 transition-colors hover:bg-bg-modal/40",
                        checked && "bg-bg-modal/30"
                      )}
                    >
                      <input
                        type="checkbox"
                        className="mt-1 h-4 w-4 shrink-0 rounded border border-bg-modal bg-bg-page accent-accent focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-0 focus:ring-offset-bg-card"
                        checked={checked}
                        onChange={() => toggleOutletType(opt.value)}
                      />
                      <span>
                        <span className="font-medium text-fg-white">{opt.title}</span>
                        <span className="mt-0.5 block text-sm text-fg-muted">{opt.description}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>

          <Button
            type="button"
            disabled={!dirty || dailyInvalid || saving || businessTypes.length === 0}
            onClick={onSaveClick}
          >
            Save Changes
          </Button>
        </div>
      )}

      <KitchenManagementSection />

      <ConfirmationModal
        open={typeModalOpen}
        title="Change outlet types"
        description="This will immediately change how orders are created and displayed in the Orders module. Active orders currently in progress will not be affected. New orders created after this change will follow the updated outlet type rules."
        destructive
        onCancel={() => setTypeModalOpen(false)}
        onConfirm={() => {
          setTypeModalOpen(false);
          void runSave();
        }}
      />
    </SettingsSectionShell>
  );
};
