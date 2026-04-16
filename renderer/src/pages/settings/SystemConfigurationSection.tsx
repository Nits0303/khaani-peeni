import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@renderer/components/ui/button";
import { ChangeAwarenessModal } from "@renderer/components/modals/ChangeAwarenessModal";
import { SelectInput } from "@renderer/components/forms/SelectInput";
import { SearchableSelectInput } from "@renderer/components/forms/SearchableSelectInput";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { ApiError, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { CURRENCIES, TIMEZONES, extractTzId, timezoneDisplayForId } from "@renderer/lib/outlet-options";
import { useToast } from "@renderer/hooks/useToast";
import type { OutletApiPayload } from "@renderer/stores/settings-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useAuthStore } from "@renderer/stores/auth-store";
import { cn } from "@renderer/lib/utils";
import { SERVER_PORT } from "@shared/constants";

const currencyOptions = CURRENCIES.map((c) => ({ value: c.code, label: c.label }));

type SyncStatusPayload = {
  total_sync_events: number;
  unprocessed_count: number;
  oldest_unprocessed_at: string | null;
  pending_conflicts: number;
  connected_devices: {
    socket_id: string;
    device_id_short: string;
    user_name: string;
    connected_at_ms: number;
  }[];
};

type ConnectivityPayload = {
  mode: "ONLINE" | "OFFLINE";
  last_check_at: string | null;
  unprocessed_sync_events: number;
};

type ConflictRow = {
  conflict_id: string;
  entity_type: string;
  entity_id: number;
  payload: {
    detected_at?: string;
    version_a?: { device_id?: string; raw?: unknown };
    version_b?: { device_id?: string; raw?: unknown };
  };
  created_at: string;
};

const receiptSnapshot = (raw: unknown): Record<string, unknown> =>
  raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};

const moneyFromPaise = (v: unknown): string => {
  const n = typeof v === "number" ? v : Number.parseInt(String(v ?? ""), 10);
  if (!Number.isFinite(n)) {
    return "—";
  }
  return (n / 100).toFixed(2);
};

const diffClass = (a: unknown, b: unknown): string =>
  JSON.stringify(a) !== JSON.stringify(b)
    ? "rounded border border-fg-yellow/50 bg-fg-yellow/10"
    : "rounded border border-bg-modal bg-bg-card";

const formatConnDuration = (connectedAtMs: number, nowMs: number): string => {
  const sec = Math.max(0, Math.floor((nowMs - connectedAtMs) / 1000));
  if (sec < 60) {
    return `${sec}s`;
  }
  const m = Math.floor(sec / 60);
  if (m < 120) {
    return `${m}m`;
  }
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
};

export const SystemConfigurationSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const permissions = useAuthStore((s) => s.permissions);
  const canSettings = permissions.includes("ACCESS_SETTINGS");
  const canConfigure = permissions.includes("CAN_CONFIGURE_SETTINGS");
  const applyFromApi = useSettingsStore((s) => s.applyFromApi);
  const { showSuccess, showError } = useToast();

  const [loading, setLoading] = useState(true);
  const [currencyCode, setCurrencyCode] = useState("");
  const [timezoneDisplay, setTimezoneDisplay] = useState("");
  const [baselineCurrency, setBaselineCurrency] = useState("");
  const [baselineTz, setBaselineTz] = useState("");
  const [awareOpen, setAwareOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const [lanIp, setLanIp] = useState(() => (typeof window !== "undefined" ? window.location.hostname : ""));
  const [syncStatus, setSyncStatus] = useState<SyncStatusPayload | null>(null);
  const [connectivity, setConnectivity] = useState<ConnectivityPayload | null>(null);
  const [conflicts, setConflicts] = useState<ConflictRow[]>([]);
  const [conflictBusyId, setConflictBusyId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [detailConflict, setDetailConflict] = useState<ConflictRow | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const api = window.electronAPI;
        if (api?.getLocalIpAddress) {
          const ip = await api.getLocalIpAddress();
          if (typeof ip === "string" && ip.trim()) {
            setLanIp(ip.trim());
          }
        }
      } catch {
        /* ignore */
      }
    })();
  }, []);

  const lanUrl = useMemo(() => `http://${lanIp}:${SERVER_PORT}`, [lanIp]);

  const refreshLanData = useCallback(async (): Promise<void> => {
    if (!token || !canSettings) {
      return;
    }
    try {
      const [st, conn] = await Promise.all([
        apiGet<SyncStatusPayload>("/api/sync/status", token),
        apiGet<ConnectivityPayload>("/api/system/connectivity", token),
      ]);
      setSyncStatus(st);
      setConnectivity(conn);
    } catch {
      /* non-fatal */
    }
  }, [token, canSettings]);

  const loadConflicts = useCallback(async (): Promise<void> => {
    if (!token || !canConfigure) {
      return;
    }
    try {
      const res = await apiGet<{ conflicts: ConflictRow[] }>("/api/sync/conflicts", token);
      setConflicts(Array.isArray(res.conflicts) ? res.conflicts : []);
    } catch {
      /* ignore */
    }
  }, [token, canConfigure]);

  useEffect(() => {
    if (!token || !canSettings) {
      return;
    }
    void refreshLanData();
    const t = window.setInterval(() => void refreshLanData(), 8000);
    return () => window.clearInterval(t);
  }, [token, canSettings, refreshLanData]);

  useEffect(() => {
    if (!token || !canConfigure) {
      return;
    }
    void loadConflicts();
    const t = window.setInterval(() => void loadConflicts(), 12_000);
    return () => window.clearInterval(t);
  }, [token, canConfigure, loadConflicts]);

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
        const cur = CURRENCIES.some((c) => c.code === data.currencyCode)
          ? data.currencyCode
          : CURRENCIES[0]!.code;
        const tzDisp = timezoneDisplayForId(data.timezone);
        setCurrencyCode(cur);
        setTimezoneDisplay(tzDisp);
        setBaselineCurrency(cur);
        setBaselineTz(tzDisp);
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

  const dirty = currencyCode !== baselineCurrency || timezoneDisplay !== baselineTz;

  const onSaveClick = (): void => {
    if (!dirty) {
      return;
    }
    setAwareOpen(true);
  };

  const persist = async (): Promise<void> => {
    if (!token) {
      return;
    }
    const cur = CURRENCIES.find((c) => c.code === currencyCode);
    if (!cur) {
      showError("Invalid currency selection.");
      return;
    }
    setSaving(true);
    try {
      const data = await apiPut<OutletApiPayload>(
        "/api/settings/outlet",
        {
          currencyCode: cur.code,
          currencySymbol: cur.symbol,
          timezone: extractTzId(timezoneDisplay),
        },
        token
      );
      applyFromApi(data);
      setBaselineCurrency(currencyCode);
      setBaselineTz(timezoneDisplay);
      showSuccess("System configuration updated successfully.");
    } catch (e) {
      if (e instanceof ApiError) {
        showError("Failed to save changes. Please try again.");
      } else {
        showError("Failed to save changes. Please try again.");
      }
    } finally {
      setSaving(false);
    }
  };

  const copyLanUrl = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(lanUrl);
      showSuccess("LAN URL copied to clipboard.");
    } catch {
      showError("Could not copy to clipboard.");
    }
  };

  const resolveConflict = async (conflictId: string, version: "A" | "B"): Promise<void> => {
    if (!token) {
      return;
    }
    setConflictBusyId(conflictId);
    try {
      await apiPost(
        "/api/sync/resolve-conflict",
        { conflict_id: conflictId, selected_version: version },
        token
      );
      showSuccess("Conflict resolved. Selected version has been applied.");
      setDetailConflict(null);
      await loadConflicts();
      await refreshLanData();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not resolve conflict.");
    } finally {
      setConflictBusyId(null);
    }
  };

  return (
    <SettingsSectionShell
      title="System Configuration"
      description="Currency and timezone used for display and timestamps across the application."
    >
      {loading ? (
        <div className="space-y-4">
          <div className="h-4 w-40 animate-pulse rounded bg-bg-modal" />
          <div className="h-10 w-full max-w-md animate-pulse rounded bg-bg-modal" />
          <div className="h-4 w-32 animate-pulse rounded bg-bg-modal" />
          <div className="h-10 w-full max-w-md animate-pulse rounded bg-bg-modal" />
        </div>
      ) : (
        <div className="max-w-2xl space-y-6">
          <SelectInput
            id="sys-currency"
            label="Currency"
            value={currencyCode}
            onChange={setCurrencyCode}
            options={currencyOptions}
          />
          <SearchableSelectInput
            id="sys-timezone"
            label="Timezone"
            value={timezoneDisplay}
            onChange={setTimezoneDisplay}
            options={TIMEZONES}
            placeholder="Search timezones…"
          />
          <Button type="button" disabled={!dirty || saving} onClick={onSaveClick}>
            Save Changes
          </Button>
        </div>
      )}

      {canSettings ? (
        <div className="mt-10 max-w-2xl space-y-4 rounded-xl border border-bg-modal bg-bg-card/40 p-5">
          <h2 className="text-base font-semibold text-fg-yellow">LAN access</h2>
          <p className="text-sm text-fg-muted">
            Other devices on the same network can access khaani-peeni at:
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={lanUrl}
              target="_blank"
              rel="noreferrer"
              className="break-all text-sm font-medium text-accent underline-offset-2 hover:underline"
            >
              {lanUrl}
            </a>
            <Button type="button" variant="secondary" size="sm" onClick={() => void copyLanUrl()}>
              Copy URL
            </Button>
          </div>
          <p className="text-sm text-fg-muted">
            Make sure all devices are connected to the same WiFi or LAN network.
          </p>
          <p className="text-xs text-fg-muted">
            This machine must allow inbound connections on port {SERVER_PORT}. The server advertises as{" "}
            <span className="text-fg-white/90">pos-local-server</span> via mDNS (best-effort). IP addresses from DHCP can
            change after a router reboot — if a tablet cannot connect, check this screen again.
          </p>
          <div className="flex flex-wrap gap-4 text-sm text-fg-muted">
            <span>
              Pending sync events:{" "}
              {syncStatus == null ? (
                "—"
              ) : syncStatus.unprocessed_count === 0 ? (
                <span className="font-medium text-fg-green">All events synced.</span>
              ) : (
                <span className="font-medium text-fg-yellow">{syncStatus.unprocessed_count}</span>
              )}
            </span>
            <span>
              Cloud connectivity:{" "}
              <span className={connectivity?.mode === "ONLINE" ? "text-fg-green" : "text-fg-yellow"}>
                {connectivity?.mode ?? "—"}
              </span>
            </span>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium text-fg-white">
              {syncStatus ? `${syncStatus.connected_devices.length} device(s) currently connected.` : "Connected devices"}
            </p>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-fg-muted">Connected devices</h3>
            {syncStatus && syncStatus.connected_devices.length > 0 ? (
              <ul className="space-y-2 text-sm text-fg-muted">
                {syncStatus.connected_devices.map((d) => (
                  <li
                    key={d.socket_id}
                    className="flex flex-wrap justify-between gap-2 rounded-md border border-bg-modal/60 bg-bg-modal/30 px-3 py-2"
                  >
                    <span className="font-mono text-fg-white">{d.device_id_short}…</span>
                    <span>{d.user_name}</span>
                    <span className="text-fg-muted">Connected {formatConnDuration(d.connected_at_ms, nowMs)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-fg-muted">No other authenticated sockets right now.</p>
            )}
          </div>
          <div className="rounded-lg border-l-4 border-blue-400 bg-bg-card p-4 text-sm shadow-sm">
            <h3 className="text-base font-semibold text-blue-300">Production deployment recommendation</h3>
            <p className="mt-2 text-fg-muted">
              For reliable LAN access in a live restaurant environment, configure your router with a DHCP reservation for
              this machine&apos;s MAC address. This ensures the server&apos;s IP address never changes, preventing devices from
              losing connection when the router reassigns IPs. Contact your network administrator or router manufacturer for
              instructions.
            </p>
          </div>
        </div>
      ) : null}

      {canConfigure && conflicts.length > 0 ? (
        <div className="mt-8 max-w-4xl space-y-3 rounded-xl border border-fg-yellow/25 bg-fg-yellow/5 p-5">
          <h2 className="text-base font-semibold text-fg-yellow">Conflict resolution</h2>
          <p className="text-sm text-fg-muted">
            Two devices produced incompatible data for the same entity. Open Resolve to compare versions side by side and
            pick which receipt to keep (the other is voided).
          </p>
          <ul className="space-y-2">
            {conflicts.map((c) => {
              const da = (c.payload?.version_a?.device_id ?? "?").slice(0, 8);
              const db = (c.payload?.version_b?.device_id ?? "?").slice(0, 8);
              const ts = c.payload?.detected_at ?? c.created_at;
              return (
                <li
                  key={c.conflict_id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-bg-modal bg-bg-card/50 px-3 py-2 text-sm"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-fg-white">
                      {c.entity_type === "order" ? "Order" : c.entity_type} #{c.entity_id}
                    </p>
                    <p className="text-xs text-fg-muted">
                      Device A ({da}…) and Device B ({db}…) — {ts}
                    </p>
                  </div>
                  <Button type="button" variant="secondary" size="sm" onClick={() => setDetailConflict(c)}>
                    Resolve
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <ChangeAwarenessModal
        open={awareOpen}
        title="Update System Configuration"
        description="Currency and/or timezone will be updated for this outlet."
        onCancel={() => setAwareOpen(false)}
        onConfirm={() => {
          setAwareOpen(false);
          void persist();
        }}
      />

      <Dialog.Root open={detailConflict != null} onOpenChange={(o) => !o && setDetailConflict(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] max-h-[90vh] w-full max-w-4xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Conflict resolution</Dialog.Title>
            {detailConflict ? (
              <div className="mt-4 text-sm text-fg-muted">
                <p className="mb-4">
                  <span className="text-fg-white">{detailConflict.entity_type}</span>{" "}
                  <span className="font-mono text-fg-white">#{detailConflict.entity_id}</span>
                  <span className="ml-2 text-xs">· {detailConflict.payload?.detected_at ?? detailConflict.created_at}</span>
                </p>
                {(() => {
                  const ra = receiptSnapshot(detailConflict.payload?.version_a?.raw);
                  const rb = receiptSnapshot(detailConflict.payload?.version_b?.raw);
                  const row = (label: string, ka: keyof typeof ra | string, kb: keyof typeof rb | string): JSX.Element => {
                    const va = ra[ka as string];
                    const vb = rb[kb as string];
                    const aDisp = ka === "total_amount" ? moneyFromPaise(va) : String(va ?? "—");
                    const bDisp = kb === "total_amount" ? moneyFromPaise(vb) : String(vb ?? "—");
                    return (
                      <div className="grid grid-cols-[1fr_auto_1fr] gap-0 border-b border-bg-modal/40 py-2 text-xs">
                        <div className={cn("p-2", diffClass(va, vb))}>
                          <span className="text-fg-muted">{label}</span>
                          <p className="font-mono text-fg-white">{aDisp}</p>
                        </div>
                        <div className="flex items-center justify-center border-x border-bg-modal/40 px-1 text-fg-muted">
                          │
                        </div>
                        <div className={cn("p-2", diffClass(va, vb))}>
                          <span className="text-fg-muted">{label}</span>
                          <p className="font-mono text-fg-white">{bDisp}</p>
                        </div>
                      </div>
                    );
                  };
                  return (
                    <div className="grid grid-cols-2 gap-0 divide-x divide-bg-modal/60 rounded-lg border border-bg-modal">
                      <div className="bg-bg-card/50 p-3">
                        <h3 className="text-sm font-semibold text-fg-yellow">Version A</h3>
                        <p className="text-xs text-fg-muted">Device {(detailConflict.payload?.version_a?.device_id ?? "?").slice(0, 8)}…</p>
                      </div>
                      <div className="bg-bg-card/50 p-3">
                        <h3 className="text-sm font-semibold text-fg-yellow">Version B</h3>
                        <p className="text-xs text-fg-muted">Device {(detailConflict.payload?.version_b?.device_id ?? "?").slice(0, 8)}…</p>
                      </div>
                      <div className="col-span-2 bg-bg-modal/30">
                        {row("Receipt ID", "receipt_id", "receipt_id")}
                        {row("Total", "total_amount", "total_amount")}
                        {row("Payment status", "payment_status", "payment_status")}
                      </div>
                    </div>
                  );
                })()}
                <div className="mt-6 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    disabled={conflictBusyId === detailConflict.conflict_id}
                    onClick={() => void resolveConflict(detailConflict.conflict_id, "A")}
                  >
                    Use version A
                  </Button>
                  <Button
                    type="button"
                    disabled={conflictBusyId === detailConflict.conflict_id}
                    onClick={() => void resolveConflict(detailConflict.conflict_id, "B")}
                  >
                    Use version B
                  </Button>
                  <Button type="button" variant="secondary" disabled title="Not available for duplicate receipts on the same order.">
                    Keep both as separate records
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setDetailConflict(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </SettingsSectionShell>
  );
};
