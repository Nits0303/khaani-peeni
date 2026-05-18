import { useCallback, useEffect, useState } from "react";
import { ToggleSwitch } from "@renderer/components/forms/ToggleSwitch";
import { Input } from "@renderer/components/ui/input";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { ApiError, apiGet, apiPut } from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";
import { cn } from "@renderer/lib/utils";

type RoleRow = { id: number; name: string; role_key: string | null };

type CategoryDef = {
  id: string;
  label: string;
  types: Array<{ type: string; label: string; description: string }>;
};

type PrefsResponse = {
  roles: RoleRow[];
  preferences_by_role: Record<string, Record<string, boolean>>;
  categories: CategoryDef[];
  batch_config: {
    stock_batching_enabled: boolean;
    stock_batch_interval_minutes: number;
  };
};

const ROLE_TAB_LABEL: Record<string, string> = {
  ADMIN: "Admin",
  MANAGER: "Manager",
  CASHIER: "Cashier",
  WAITER: "Waiter",
  KITCHEN_STAFF: "Kitchen Staff",
};

export const NotificationPreferencesSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const { showError } = useToast();
  const [loading, setLoading] = useState(true);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [categories, setCategories] = useState<CategoryDef[]>([]);
  const [prefsByRole, setPrefsByRole] = useState<Record<string, Record<string, boolean>>>({});
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [batchEnabled, setBatchEnabled] = useState(false);
  const [batchInterval, setBatchInterval] = useState(30);
  const [savedKey, setSavedKey] = useState<string | null>(null);

  const flashSaved = (key: string): void => {
    setSavedKey(key);
    window.setTimeout(() => {
      setSavedKey((prev) => (prev === key ? null : prev));
    }, 1500);
  };

  const load = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const data = await apiGet<PrefsResponse>("/api/settings/notification-preferences", token);
      setRoles(data.roles ?? []);
      setCategories(data.categories ?? []);
      setPrefsByRole(data.preferences_by_role ?? {});
      setBatchEnabled(Boolean(data.batch_config?.stock_batching_enabled));
      setBatchInterval(data.batch_config?.stock_batch_interval_minutes ?? 30);
      setSelectedRoleId((prev) => {
        if (prev != null && data.roles?.some((r) => r.id === prev)) {
          return prev;
        }
        return data.roles?.[0]?.id ?? null;
      });
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load notification preferences.");
    } finally {
      setLoading(false);
    }
  }, [token, showError]);

  useEffect(() => {
    void load();
  }, [load]);

  const setPref = async (roleId: number, notificationType: string, isEnabled: boolean): Promise<void> => {
    if (!token) {
      return;
    }
    setPrefsByRole((prev) => ({
      ...prev,
      [String(roleId)]: {
        ...(prev[String(roleId)] ?? {}),
        [notificationType]: isEnabled,
      },
    }));
    try {
      await apiPut(
        "/api/settings/notification-preferences",
        { role_id: roleId, notification_type: notificationType, is_enabled: isEnabled },
        token
      );
      flashSaved(`pref-${roleId}-${notificationType}`);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not save preference.");
      void load();
    }
  };

  const saveBatchConfig = async (enabled: boolean, interval: number): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPut(
        "/api/settings/notification-batch-config",
        {
          stock_batching_enabled: enabled,
          stock_batch_interval_minutes: interval,
        },
        token
      );
      flashSaved("batch");
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not save batching settings.");
      void load();
    }
  };

  const rolePrefs = selectedRoleId != null ? prefsByRole[String(selectedRoleId)] ?? {} : {};

  if (loading) {
    return (
      <SettingsSectionShell
        title="Notifications"
        description="Control which roles receive each notification type."
      >
        <p className="text-sm text-fg-muted">Loading…</p>
      </SettingsSectionShell>
    );
  }

  return (
    <SettingsSectionShell
      title="Notifications"
      description="Configure which roles receive each notification. Changes apply immediately for connected users."
    >
      <div className="flex flex-wrap gap-2">
        {roles.map((r) => (
          <button
            key={r.id}
            type="button"
            className={cn(
              "rounded-full px-4 py-2 text-sm font-medium transition-colors",
              selectedRoleId === r.id
                ? "bg-accent text-bg-page"
                : "border border-bg-modal bg-bg-card text-fg-muted hover:text-fg-white"
            )}
            onClick={() => setSelectedRoleId(r.id)}
          >
            {ROLE_TAB_LABEL[r.role_key ?? ""] ?? r.name}
          </button>
        ))}
      </div>

      <div className="mt-8 space-y-8">
        {categories.map((cat) => (
          <section key={cat.id}>
            <h2 className="text-sm font-semibold text-accent">{cat.label}</h2>
            <div className="mt-2 border-b border-bg-modal/60" />
            <ul className="mt-4 space-y-3">
              {cat.types.map((t) => {
                const enabled = rolePrefs[t.type] !== false;
                const saveId = `pref-${selectedRoleId}-${t.type}`;
                return (
                  <li
                    key={t.type}
                    className="flex items-start justify-between gap-4 rounded-lg border border-bg-modal/40 bg-bg-card/40 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-fg-white">{t.label}</p>
                      <p className="mt-0.5 text-xs text-fg-muted">{t.description}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {savedKey === saveId ? (
                        <span className="text-xs font-medium text-fg-green">Saved</span>
                      ) : null}
                      <ToggleSwitch
                        id={`notif-${selectedRoleId}-${t.type}`}
                        ariaLabel={`${t.label} for role`}
                        checked={enabled}
                        disabled={selectedRoleId == null}
                        onCheckedChange={(v) => {
                          if (selectedRoleId != null) {
                            void setPref(selectedRoleId, t.type, v);
                          }
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>

            {cat.id === "stock" ? (
              <div className="mt-4 rounded-lg border border-bg-modal bg-bg-modal/30 p-4">
                <p className="text-sm font-medium text-fg-white">Stock Alert Batching</p>
                <p className="mt-1 text-xs text-fg-muted">
                  Instead of receiving one notification per ingredient when stock is low, batch all
                  low-stock alerts together and receive a single summary notification at a regular
                  interval.
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <ToggleSwitch
                    id="stock-batch-enabled"
                    label="Enable Batching"
                    checked={batchEnabled}
                    onCheckedChange={(v) => {
                      setBatchEnabled(v);
                      void saveBatchConfig(v, batchInterval);
                    }}
                  />
                  {savedKey === "batch" ? (
                    <span className="text-xs font-medium text-fg-green">Saved</span>
                  ) : null}
                </div>
                {batchEnabled ? (
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <span className="text-sm text-fg-muted">Send summary every</span>
                    <Input
                      type="number"
                      min={5}
                      max={120}
                      step={5}
                      value={batchInterval}
                      className="h-9 w-20 text-center"
                      onChange={(e) => {
                        const n = Number.parseInt(e.target.value, 10);
                        if (Number.isFinite(n)) {
                          const clamped = Math.min(120, Math.max(5, Math.round(n / 5) * 5));
                          setBatchInterval(clamped);
                        }
                      }}
                      onBlur={() => {
                        void saveBatchConfig(batchEnabled, batchInterval);
                      }}
                    />
                    <span className="text-sm text-fg-muted">minutes</span>
                  </div>
                ) : null}
                {batchEnabled ? (
                  <p className="mt-2 text-xs text-fg-muted">
                    Low stock alerts will be collected and delivered as one summary notification
                    every {batchInterval} minutes.
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>
        ))}
      </div>
    </SettingsSectionShell>
  );
};
