import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  ChefHat,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCcw,
  Trash2,
  UserCog,
} from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Badge } from "@renderer/components/ui/badge";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { InfoModal } from "@renderer/components/modals/InfoModal";
import { TextInput } from "@renderer/components/forms/TextInput";
import { SelectInput } from "@renderer/components/forms/SelectInput";
import { Label } from "@renderer/components/ui/label";
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPost,
  apiPut,
  getApiErrorMessage,
} from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";
import { cn } from "@renderer/lib/utils";
import { KITCHEN_MODE_DESCRIPTION, KITCHEN_MODE_LABEL } from "@renderer/lib/kitchen-routing-labels";

type KitchenMode = "SINGULAR" | "FLOOR_LOCKED" | "UNIVERSAL";

/** Tailwind `w-44` — fallback before the portaled menu mounts and `offsetWidth` is available. */
const KITCHEN_CARD_MENU_WIDTH_FALLBACK_PX = 176;
const KITCHEN_CARD_MENU_GAP_PX = 4;
/** Nudge the panel left so its right edge lines up with the ⋮ (sub-pixel + border). */
const KITCHEN_CARD_MENU_ANCHOR_INSET_PX = 6;
/** Fallback height before the portaled menu has measured `offsetHeight`. */
const KITCHEN_CARD_MENU_EST_HEIGHT_PX = 216;

interface KitchenRow {
  id: number;
  name: string;
  mode: KitchenMode;
  floor_id: number;
  floor_name: string | null;
  is_active: boolean;
  is_main: boolean;
  pending_singular_activation: boolean;
  assigned_staff_count: number;
  assigned_item_count: number;
}

interface DeactivationImpact {
  affected_items_count: number;
  chained_kitchens: { id: number; name: string }[];
  available_fallback_kitchens: { id: number; name: string }[];
}

interface StationGroupRow {
  id: number;
  name: string;
  routing_strategy: string;
  is_active: boolean;
  members: { kitchen_id: number; kitchen_name: string }[];
}

interface ConfigPayload {
  mode: KitchenMode;
  unassigned_item_count: number;
}

interface FloorRow {
  id: number;
  name: string;
  is_default?: boolean;
}

interface AssignableStaffRow {
  id: number;
  name: string;
  username: string;
  kitchen_id: number | null;
  current_kitchen_name: string | null;
}

const MODE_LABEL = KITCHEN_MODE_LABEL;
const MODE_DESCRIPTIONS = KITCHEN_MODE_DESCRIPTION;

export const KitchenManagementSection = (): JSX.Element | null => {
  const token = useAuthStore((s) => s.token);
  const permissions = useAuthStore((s) => s.permissions);
  const canManage = permissions.includes("CAN_MANAGE_KITCHENS");
  const canView = permissions.includes("CAN_CONFIGURE_SETTINGS") || canManage;
  const { showSuccess, showError } = useToast();

  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<ConfigPayload | null>(null);
  const [kitchens, setKitchens] = useState<KitchenRow[]>([]);
  const [stationGroups, setStationGroups] = useState<StationGroupRow[]>([]);
  const [floors, setFloors] = useState<FloorRow[]>([]);
  const [activeMenuId, setActiveMenuId] = useState<number | null>(null);
  /** Kitchen card that currently has the ⋮ menu open — used to close only on outside click. */
  const openMenuCardRef = useRef<HTMLLIElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuPortalRef = useRef<HTMLDivElement | null>(null);
  const [menuFixedStyle, setMenuFixedStyle] = useState<{ top: number; left: number } | null>(null);

  const updateKitchenMenuPosition = useCallback((): void => {
    if (activeMenuId === null) {
      setMenuFixedStyle(null);
      return;
    }
    const trigger = menuTriggerRef.current;
    if (!trigger) {
      setMenuFixedStyle(null);
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;
    const W = menuPortalRef.current?.offsetWidth ?? KITCHEN_CARD_MENU_WIDTH_FALLBACK_PX;
    const measuredH = menuPortalRef.current?.offsetHeight ?? 0;
    const H = measuredH > 0 ? measuredH : KITCHEN_CARD_MENU_EST_HEIGHT_PX;
    const G = KITCHEN_CARD_MENU_GAP_PX;

    // Open upward so the panel sits directly above the ⋮ (popover-style).
    let top = rect.top - H - G;
    if (top < pad) {
      // Not enough room above the viewport — tuck below the button instead.
      top = rect.bottom + G;
    }
    if (top + H > vh - pad) {
      top = Math.max(pad, vh - H - pad);
    }
    if (top < pad) {
      top = pad;
    }

    // Right-align with the ⋮: panel's right edge meets the trigger's right edge (slight inset).
    let left = rect.right - W - KITCHEN_CARD_MENU_ANCHOR_INSET_PX;
    const maxLeft = vw - W - pad;
    const minLeft = pad;

    if (left < minLeft) {
      // Not enough space when right-aligned — tuck under the trigger's left edge instead.
      left = Math.max(minLeft, Math.min(rect.left, maxLeft));
    }
    if (left + W > vw - pad) {
      left = maxLeft;
    }
    if (left < minLeft) {
      left = minLeft;
    }

    setMenuFixedStyle({ top, left });
  }, [activeMenuId]);

  useLayoutEffect(() => {
    if (activeMenuId === null) {
      setMenuFixedStyle(null);
      return;
    }
    openMenuCardRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    updateKitchenMenuPosition();
    // After the portaled menu mounts, re-measure width (Tailwind `w-44` = 11rem) and re-anchor.
    const id = window.requestAnimationFrame(() => {
      updateKitchenMenuPosition();
    });
    return () => window.cancelAnimationFrame(id);
  }, [activeMenuId, updateKitchenMenuPosition]);

  useEffect(() => {
    if (activeMenuId === null) {
      return;
    }
    const onScrollOrResize = (): void => {
      updateKitchenMenuPosition();
    };
    window.addEventListener("resize", onScrollOrResize);
    document.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      window.removeEventListener("resize", onScrollOrResize);
      document.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [activeMenuId, updateKitchenMenuPosition]);

  useEffect(() => {
    if (activeMenuId === null) {
      return;
    }
    const onPointerDown = (e: PointerEvent): void => {
      const t = e.target;
      if (!(t instanceof Node)) {
        return;
      }
      if (openMenuCardRef.current?.contains(t)) {
        return;
      }
      if (menuPortalRef.current?.contains(t)) {
        return;
      }
      setActiveMenuId(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [activeMenuId]);

  const [modeConfirm, setModeConfirm] = useState<KitchenMode | null>(null);
  const [modeSaving, setModeSaving] = useState(false);
  const [modeSwitchSingularOption, setModeSwitchSingularOption] = useState<"REDIRECT" | "DISABLE_ITEMS">("REDIRECT");
  const [modeCancelOutstandingOrders, setModeCancelOutstandingOrders] = useState(false);

  const [editing, setEditing] = useState<KitchenRow | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [formName, setFormName] = useState("");
  const [formFloorId, setFormFloorId] = useState<string>("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [formSaving, setFormSaving] = useState(false);

  const [deactivateTarget, setDeactivateTarget] = useState<KitchenRow | null>(null);
  const [deactivateImpact, setDeactivateImpact] = useState<DeactivationImpact | null>(null);
  const [deactivateLoading, setDeactivateLoading] = useState(false);
  const [deactivateOption, setDeactivateOption] = useState<"REDIRECT" | "DISABLE_ITEMS">("REDIRECT");
  const [deactivateFallbackId, setDeactivateFallbackId] = useState<string>("");
  const [deactivateChainPick, setDeactivateChainPick] = useState<Record<number, string>>({});
  const [reactivateTarget, setReactivateTarget] = useState<KitchenRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<KitchenRow | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [blockedOpen, setBlockedOpen] = useState<{ title: string; message: string } | null>(null);

  const [staffModal, setStaffModal] = useState<{ kitchen: KitchenRow; rows: AssignableStaffRow[] } | null>(
    null
  );
  const [staffSelected, setStaffSelected] = useState<Set<number>>(new Set());
  const [staffSaving, setStaffSaving] = useState(false);

  const [sgModalOpen, setSgModalOpen] = useState(false);
  const [sgEditing, setSgEditing] = useState<StationGroupRow | null>(null);
  const [sgDeleteConfirm, setSgDeleteConfirm] = useState(false);
  const [sgName, setSgName] = useState("");
  const [sgStrategy, setSgStrategy] = useState<"ROUND_ROBIN" | "LEAST_LOADED" | "MANUAL">("MANUAL");
  const [sgKitchenIds, setSgKitchenIds] = useState<Set<number>>(new Set());
  const [sgSaving, setSgSaving] = useState(false);
  const [sgDeleting, setSgDeleting] = useState(false);

  const resetSgForm = (): void => {
    setSgEditing(null);
    setSgDeleteConfirm(false);
    setSgName("");
    setSgStrategy("MANUAL");
    setSgKitchenIds(new Set());
  };

  const openSgAdd = (): void => {
    resetSgForm();
    setSgModalOpen(true);
  };

  const openSgEdit = (group: StationGroupRow): void => {
    if (!canManage) return;
    setSgEditing(group);
    setSgDeleteConfirm(false);
    setSgName(group.name);
    setSgStrategy(
      group.routing_strategy === "ROUND_ROBIN" || group.routing_strategy === "LEAST_LOADED"
        ? group.routing_strategy
        : "MANUAL"
    );
    setSgKitchenIds(new Set(group.members.map((m) => m.kitchen_id)));
    setSgModalOpen(true);
  };

  const handleSgModalOpenChange = (open: boolean): void => {
    setSgModalOpen(open);
    if (!open) {
      resetSgForm();
    }
  };

  const loadAll = useCallback(async (): Promise<void> => {
    if (!token || !canView) {
      return;
    }
    setLoading(true);
    try {
      const [cfg, kit, fl, groups] = await Promise.all([
        apiGet<ConfigPayload>("/api/kitchens/config", token),
        apiGet<{ kitchens: KitchenRow[] }>("/api/kitchens", token),
        apiGet<{ floors: FloorRow[] }>("/api/kitchens/floors", token),
        apiGet<{ station_groups: StationGroupRow[] }>("/api/station-groups", token),
      ]);
      setConfig(cfg);
      setKitchens(kit.kitchens);
      setFloors(fl.floors);
      setStationGroups(groups.station_groups ?? []);
    } catch (e) {
      showError(getApiErrorMessage(e, "Failed to load kitchens."));
    } finally {
      setLoading(false);
    }
  }, [token, canView, showError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!deactivateTarget || !token || !canManage) {
      setDeactivateImpact(null);
      setDeactivateLoading(false);
      return;
    }
    let cancelled = false;
    setDeactivateImpact(null);
    setDeactivateOption("REDIRECT");
    setDeactivateFallbackId("");
    setDeactivateChainPick({});
    setDeactivateLoading(true);
    void apiGet<DeactivationImpact>(`/api/kitchens/${deactivateTarget.id}/check-deactivation-impact`, token)
      .then((d) => {
        if (!cancelled) {
          setDeactivateImpact(d);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          showError(getApiErrorMessage(e, "Could not load deactivation details."));
          setDeactivateTarget(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setDeactivateLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [deactivateTarget, token, canManage, showError]);

  useEffect(() => {
    if (!deactivateImpact || deactivateTarget == null) {
      return;
    }
    const opts = deactivateImpact.available_fallback_kitchens.filter((k) => k.id !== deactivateTarget.id);
    if (opts.length === 0) {
      return;
    }
    setDeactivateFallbackId((prev) => (prev ? prev : String(opts[0]!.id)));
  }, [deactivateImpact, deactivateTarget]);

  const mode: KitchenMode = config?.mode ?? "SINGULAR";

  const activeKitchens = useMemo(() => kitchens.filter((k) => k.is_active), [kitchens]);
  /** Active kitchens first, then inactive — single list so deactivated stations stay visible. */
  const kitchensSorted = useMemo(() => {
    const copy = [...kitchens];
    copy.sort((a, b) => {
      if (a.is_active !== b.is_active) {
        return a.is_active ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
    return copy;
  }, [kitchens]);

  const menuKitchen = useMemo(
    () => activeKitchens.find((k) => k.id === activeMenuId) ?? null,
    [activeKitchens, activeMenuId]
  );

  useEffect(() => {
    if (activeMenuId !== null && !activeKitchens.some((k) => k.id === activeMenuId)) {
      setActiveMenuId(null);
    }
  }, [activeKitchens, activeMenuId]);

  const requestModeChange = (next: KitchenMode): void => {
    if (next === mode) {
      return;
    }
    setModeSwitchSingularOption("REDIRECT");
    setModeCancelOutstandingOrders(false);
    setModeConfirm(next);
  };

  const confirmModeChange = async (): Promise<void> => {
    if (!modeConfirm || !token) {
      return;
    }
    const switchingToSingular = modeConfirm === "SINGULAR" && mode !== "SINGULAR";
    setModeSaving(true);
    try {
      const payload: Record<string, unknown> = {
        mode: modeConfirm,
        cancel_outstanding_orders: modeCancelOutstandingOrders,
      };
      if (switchingToSingular) {
        payload.option = modeSwitchSingularOption;
      }
      const data = await apiPut<ConfigPayload>("/api/kitchens/config", payload, token);
      setConfig(data);
      showSuccess(`Routing mode updated to ${MODE_LABEL[data.mode]}.`);
      setModeConfirm(null);
      await loadAll();
    } catch (e) {
      const msg = getApiErrorMessage(e, "Could not change routing mode.");
      showError(msg);
    } finally {
      setModeSaving(false);
    }
  };

  const openCreate = (): void => {
    setFormName("");
    setFormFloorId("");
    setFormErr(null);
    setCreateOpen(true);
  };

  const openEdit = (row: KitchenRow): void => {
    setEditing(row);
    setFormName(row.name);
    setFormFloorId(String(row.floor_id));
    setFormErr(null);
    setActiveMenuId(null);
  };

  const closeForm = (): void => {
    setEditing(null);
    setCreateOpen(false);
    setFormErr(null);
    setFormSaving(false);
  };

  const saveCreate = async (): Promise<void> => {
    if (!token) {
      return;
    }
    const name = formName.trim();
    if (!name) {
      setFormErr("Kitchen name is required.");
      return;
    }
    if (floors.length === 0) {
      setFormErr("Add a floor in Branch Layout before creating a kitchen.");
      return;
    }
    if (!formFloorId) {
      setFormErr("Please select a floor. Every kitchen must belong to a floor.");
      return;
    }
    setFormSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name,
        floor_id: Number.parseInt(formFloorId, 10),
      };
      const created = await apiPost<KitchenRow>("/api/kitchens", payload, token);
      if (mode === "SINGULAR" && !created.is_active && created.pending_singular_activation) {
        showSuccess(
          "Kitchen created as inactive. It will activate automatically when you leave Singular routing mode."
        );
      } else {
        showSuccess("Kitchen created.");
      }
      closeForm();
      await loadAll();
    } catch (e) {
      const msg = getApiErrorMessage(e, "Could not create kitchen.");
      if (e instanceof ApiError && e.code === "DUPLICATE_NAME") {
        setFormErr(msg);
      } else {
        showError(msg);
      }
    } finally {
      setFormSaving(false);
    }
  };

  const saveEdit = async (): Promise<void> => {
    if (!editing || !token) {
      return;
    }
    const name = formName.trim();
    if (!name) {
      setFormErr("Kitchen name is required.");
      return;
    }
    if (floors.length === 0) {
      setFormErr("Add a floor in Branch Layout before saving this kitchen.");
      return;
    }
    if (!formFloorId) {
      setFormErr("Please select a floor. Every kitchen must belong to a floor.");
      return;
    }
    setFormSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name,
        floor_id: Number.parseInt(formFloorId, 10),
      };
      await apiPut<KitchenRow>(`/api/kitchens/${editing.id}`, payload, token);
      showSuccess("Kitchen updated.");
      closeForm();
      await loadAll();
    } catch (e) {
      const msg = getApiErrorMessage(e, "Could not update kitchen.");
      if (e instanceof ApiError && e.code === "DUPLICATE_NAME") {
        setFormErr(msg);
      } else {
        showError(msg);
      }
    } finally {
      setFormSaving(false);
    }
  };

  const submitDeactivate = async (): Promise<void> => {
    if (!deactivateTarget || !token) {
      return;
    }
    if (!deactivateImpact && !deactivateLoading) {
      showError("Deactivation details are not loaded yet.");
      return;
    }
    if (deactivateLoading) {
      return;
    }
    const impact = deactivateImpact;
    if (!impact) {
      return;
    }
    if (deactivateOption === "REDIRECT" && !deactivateFallbackId) {
      showError("Choose a fallback kitchen to receive KOTs for items still assigned here.");
      return;
    }
    const chainPayload: Record<string, number> = {};
    for (const ch of impact.chained_kitchens) {
      const v = deactivateChainPick[ch.id];
      if (!v) {
        showError(`Choose a new fallback for kitchen "${ch.name}" (it currently falls back to this one).`);
        return;
      }
      chainPayload[String(ch.id)] = Number.parseInt(v, 10);
    }
    setBusyAction(true);
    try {
      const body: Record<string, unknown> = {
        option: deactivateOption,
        chain_fallbacks: chainPayload,
      };
      if (deactivateOption === "REDIRECT") {
        body.fallback_kitchen_id = Number.parseInt(deactivateFallbackId, 10);
      }
      await apiPut(`/api/kitchens/${deactivateTarget.id}/deactivate`, body, token);
      showSuccess("Kitchen deactivated.");
      setDeactivateTarget(null);
      await loadAll();
    } catch (e) {
      if (e instanceof ApiError && e.code === "KITCHEN_HAS_ACTIVE_KOTS") {
        setDeactivateTarget(null);
        setBlockedOpen({ title: "Cannot deactivate kitchen", message: e.message });
      } else {
        showError(getApiErrorMessage(e, "Could not deactivate kitchen."));
      }
    } finally {
      setBusyAction(false);
    }
  };

  const doReactivate = async (): Promise<void> => {
    const row = reactivateTarget;
    if (!row || !token) {
      return;
    }
    try {
      await apiPut(`/api/kitchens/${row.id}/reactivate`, {}, token);
      showSuccess("Kitchen reactivated.");
      setReactivateTarget(null);
      await loadAll();
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not reactivate kitchen."));
    }
  };

  const doDelete = async (): Promise<void> => {
    if (!deleteTarget || !token) {
      return;
    }
    setBusyAction(true);
    try {
      await apiDelete(`/api/kitchens/${deleteTarget.id}`, token);
      showSuccess("Kitchen deleted.");
      setDeleteTarget(null);
      await loadAll();
    } catch (e) {
      if (
        e instanceof ApiError &&
        (e.code === "KITCHEN_HAS_HISTORY" || e.code === "KITCHEN_HAS_ITEMS")
      ) {
        setDeleteTarget(null);
        setBlockedOpen({ title: "Cannot delete kitchen", message: e.message });
      } else {
        showError(getApiErrorMessage(e, "Could not delete kitchen."));
      }
    } finally {
      setBusyAction(false);
    }
  };

  const openStaffModal = async (row: KitchenRow): Promise<void> => {
    if (!token) {
      return;
    }
    setActiveMenuId(null);
    try {
      const data = await apiGet<{ staff: AssignableStaffRow[] }>(`/api/kitchens/${row.id}/staff`, token);
      setStaffModal({ kitchen: row, rows: data.staff });
      setStaffSelected(new Set(data.staff.filter((s) => s.kitchen_id === row.id).map((s) => s.id)));
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load staff."));
    }
  };

  const toggleStaffSelected = (id: number): void => {
    setStaffSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const saveStaffAssignment = async (): Promise<void> => {
    if (!staffModal || !token) {
      return;
    }
    setStaffSaving(true);
    try {
      await apiPost(
        `/api/kitchens/${staffModal.kitchen.id}/assign-staff`,
        { user_ids: [...staffSelected] },
        token
      );
      showSuccess("Staff assignment updated.");
      setStaffModal(null);
      await loadAll();
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not update staff assignment."));
    } finally {
      setStaffSaving(false);
    }
  };

  if (!canView) {
    return null;
  }

  const modeOptions: KitchenMode[] = ["SINGULAR", "FLOOR_LOCKED", "UNIVERSAL"];
  const unassignedCount = config?.unassigned_item_count ?? 0;

  return (
    <section className="mt-10 space-y-6 border-t border-bg-modal pt-8" aria-labelledby="kitchen-mgmt">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="kitchen-mgmt" className="text-lg font-semibold text-fg-white">
            Kitchen Management
          </h2>
          <p className="mt-1 text-sm text-fg-muted">
            Configure how Kitchen Order Tickets (KOTs) are routed across one or more physical kitchens in this branch.
          </p>
        </div>
        {canManage ? (
          <Button type="button" variant="secondary" size="sm" className="gap-1" onClick={() => void loadAll()}>
            <RefreshCcw className="h-3.5 w-3.5" /> Refresh
          </Button>
        ) : null}
      </header>

      {loading ? (
        <div className="space-y-3">
          <div className="h-24 animate-pulse rounded-lg bg-bg-modal" />
          <div className="h-24 animate-pulse rounded-lg bg-bg-modal" />
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <Label className="text-fg-white">Routing mode</Label>
            <div className="grid gap-3 md:grid-cols-3">
              {modeOptions.map((m) => {
                const active = mode === m;
                return (
                  <button
                    key={m}
                    type="button"
                    disabled={!canManage}
                    onClick={() => requestModeChange(m)}
                    className={cn(
                      "flex flex-col gap-2 rounded-lg border p-4 text-left transition-colors",
                      active
                        ? "border-accent bg-accent/10 ring-1 ring-accent"
                        : "border-bg-modal bg-bg-card hover:border-accent/40",
                      !canManage && "cursor-not-allowed opacity-60"
                    )}
                  >
                    <span className="flex items-center justify-between text-sm font-semibold text-fg-white">
                      <span className="flex items-center gap-2">
                        <ChefHat className="h-4 w-4" />
                        {MODE_LABEL[m]}
                      </span>
                      {active ? (
                        <Badge variant="success" className="border-0">
                          Active
                        </Badge>
                      ) : null}
                    </span>
                    <span className="text-xs leading-relaxed text-fg-muted">{MODE_DESCRIPTIONS[m]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {mode !== "SINGULAR" && unassignedCount > 0 ? (
            <div className="flex items-start gap-3 rounded-lg border border-fg-yellow/40 bg-fg-yellow/10 p-4 text-sm text-fg-yellow">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">
                  {unassignedCount} menu item{unassignedCount === 1 ? "" : "s"} have no kitchen assigned.
                </p>
                <p className="mt-0.5 text-xs text-fg-yellow/90">
                  KOTs containing these items will be rejected. Please assign them in the Menu module.
                </p>
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-fg-muted">Kitchens</h3>
            {canManage ? (
              <Button type="button" size="sm" className="gap-1" onClick={openCreate}>
                <Plus className="h-3.5 w-3.5" /> Add Kitchen
              </Button>
            ) : null}
          </div>

          {kitchens.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-bg-modal py-12 text-sm text-fg-muted">
              <ChefHat className="mb-2 h-10 w-10" aria-hidden />
              No kitchens yet. Add one to start routing KOTs.
            </div>
          ) : (
            <div className="space-y-3">
              {activeKitchens.length === 0 ? (
                <div className="rounded-lg border border-fg-yellow/40 bg-fg-yellow/10 px-4 py-3 text-sm text-fg-yellow">
                  <p className="font-medium">No active kitchen</p>
                  <p className="mt-1 text-xs text-fg-yellow/90">
                    Deactivated kitchens stay listed below — use Reactivate to turn one back on, or add a new kitchen.
                    Deactivate does not delete a kitchen.
                  </p>
                </div>
              ) : null}
              <ul className="grid items-start gap-3 lg:grid-cols-2">
                {kitchensSorted.map((k) =>
                  k.is_active ? (
                    <li
                      key={k.id}
                      ref={(el) => {
                        if (activeMenuId === k.id) {
                          openMenuCardRef.current = el;
                        } else if (openMenuCardRef.current === el) {
                          openMenuCardRef.current = null;
                        }
                      }}
                      className="relative flex flex-col gap-3 rounded-lg border border-bg-modal bg-bg-card p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-1">
                          <p className="flex flex-wrap items-center gap-2 font-medium text-fg-white">
                            <ChefHat className="h-4 w-4 shrink-0" /> {k.name}
                            {k.is_main ? (
                              <Badge variant="secondary" className="border-0 text-[10px] uppercase tracking-wide text-fg-muted">
                                Main
                              </Badge>
                            ) : null}
                            <Badge variant="success" className="border-0 text-[10px] uppercase tracking-wide">
                              Active
                            </Badge>
                          </p>
                          <p className="text-xs text-fg-muted">
                            {k.floor_name ? `Floor: ${k.floor_name}` : `Floor #${k.floor_id}`}
                          </p>
                          {mode === "UNIVERSAL" ? (
                            <p className="text-xs text-fg-muted/80">KOTs follow item assignment (not floor).</p>
                          ) : null}
                        </div>
                        {canManage ? (
                          <div className="relative">
                            <Button
                              ref={activeMenuId === k.id ? menuTriggerRef : undefined}
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0"
                              aria-label={`Manage ${k.name}`}
                              aria-expanded={activeMenuId === k.id}
                              onClick={() => setActiveMenuId((id) => (id === k.id ? null : k.id))}
                            >
                              <MoreVertical className="h-4 w-4" />
                            </Button>
                          </div>
                        ) : null}
                      </div>
                      <div className="flex gap-2 text-xs text-fg-muted">
                        <Badge variant="secondary" className="border-0">
                          {k.assigned_staff_count} staff
                        </Badge>
                        <Badge variant="secondary" className="border-0">
                          {k.assigned_item_count} item{k.assigned_item_count === 1 ? "" : "s"}
                        </Badge>
                      </div>
                    </li>
                  ) : (
                    <li
                      key={k.id}
                      className="relative flex flex-col gap-3 rounded-lg border border-bg-modal/80 bg-bg-card/70 p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-1">
                          <p className="flex flex-wrap items-center gap-2 font-medium text-fg-muted">
                            <ChefHat className="h-4 w-4 shrink-0" /> {k.name}
                            <Badge variant="secondary" className="border-0 text-[10px] uppercase tracking-wide text-fg-muted">
                              Inactive
                            </Badge>
                          </p>
                          <p className="text-xs text-fg-muted/90">
                            {k.floor_name ? `Floor: ${k.floor_name}` : `Floor #${k.floor_id}`}
                          </p>
                          {k.pending_singular_activation ? (
                            <p className="text-xs text-fg-muted/90">
                              Inactive — will activate automatically when you leave Singular routing mode.
                            </p>
                          ) : null}
                          <p className="text-xs text-fg-muted/80">
                            Not receiving KOTs. This kitchen was deactivated, not deleted — you can reactivate it anytime.
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                        <Badge variant="secondary" className="border-0">
                          {k.assigned_staff_count} staff
                        </Badge>
                        <Badge variant="secondary" className="border-0">
                          {k.assigned_item_count} item{k.assigned_item_count === 1 ? "" : "s"}
                        </Badge>
                      </div>
                      {canManage ? (
                        <div className="flex flex-wrap gap-2 border-t border-bg-modal/50 pt-3">
                          <Button type="button" size="sm" className="bg-accent text-bg-page hover:brightness-110" onClick={() => setReactivateTarget(k)}>
                            Reactivate
                          </Button>
                          <Button type="button" variant="secondary" size="sm" onClick={() => openEdit(k)}>
                            Edit
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  )
                )}
              </ul>
            </div>
          )}

          {mode !== "SINGULAR" ? (
            <div className="mt-8 space-y-3 border-t border-bg-modal pt-6">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold uppercase tracking-wide text-fg-yellow">Station Groups</h3>
                {canManage ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="gap-1"
                    onClick={openSgAdd}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Station Group
                  </Button>
                ) : null}
              </div>
              {stationGroups.length === 0 ? (
                <p className="text-sm text-fg-muted">
                  Station groups let multiple kitchens share the same menu items with round-robin or least-loaded routing.
                </p>
              ) : (
                <ul className="grid gap-3 lg:grid-cols-2">
                  {stationGroups.map((g) => (
                    <li key={g.id}>
                      <button
                        type="button"
                        disabled={!canManage}
                        onClick={() => openSgEdit(g)}
                        className={cn(
                          "w-full rounded-lg border border-bg-modal bg-bg-card p-4 text-left transition-colors",
                          canManage &&
                            "cursor-pointer hover:border-accent/40 hover:bg-bg-card/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                          !canManage && "cursor-default opacity-90"
                        )}
                      >
                        <p className="font-medium text-fg-white">{g.name}</p>
                        <p className="mt-1 text-xs text-fg-muted">
                          {g.routing_strategy.replace(/_/g, " ")} ·{" "}
                          {g.members.map((m) => m.kitchen_name).join(", ")}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </>
      )}

      <Dialog.Root open={sgModalOpen} onOpenChange={handleSgModalOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay forceMount className="app-modal-overlay fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content
            forceMount
            className="app-modal-content fixed left-1/2 top-1/2 z-[80] max-h-[90vh] w-full max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line bg-bg-modal p-6 shadow-sm focus:outline-none"
          >
            <Dialog.Title className="text-lg font-semibold text-fg-white">
              {sgEditing ? "Edit Station Group" : "Add Station Group"}
            </Dialog.Title>
            <div className="mt-4 space-y-4">
              <TextInput id="sg-name" label="Group name" value={sgName} onChange={(e) => setSgName(e.target.value)} />
              <div>
                <Label className="text-fg-muted">Routing strategy</Label>
                <select
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white"
                  value={sgStrategy}
                  onChange={(e) => setSgStrategy(e.target.value as typeof sgStrategy)}
                >
                  <option value="ROUND_ROBIN">Round Robin</option>
                  <option value="LEAST_LOADED">Least Loaded</option>
                  <option value="MANUAL">Manual (starts with Round Robin)</option>
                </select>
              </div>
              {mode === "FLOOR_LOCKED" ? (
                <p className="text-xs leading-relaxed text-fg-muted">
                  In Floor Mode, all kitchens in a group should ideally be on the same floor. Cross-floor groups are
                  allowed, but floor routing applies first.
                </p>
              ) : null}
              <div>
                <Label className="text-fg-muted">Member kitchens (pick at least 2)</Label>
                <div className="mt-2 max-h-40 space-y-2 overflow-y-auto rounded border border-bg-modal p-2">
                  {activeKitchens.length === 0 ? (
                    <p className="text-xs text-fg-muted">No active kitchens. Add kitchens before creating a group.</p>
                  ) : (
                    activeKitchens.map((k) => (
                      <label key={k.id} className="flex cursor-pointer items-center gap-2 text-sm text-fg-white">
                        <input
                          type="checkbox"
                          checked={sgKitchenIds.has(k.id)}
                          onChange={() => {
                            setSgKitchenIds((prev) => {
                              const n = new Set(prev);
                              if (n.has(k.id)) n.delete(k.id);
                              else n.add(k.id);
                              return n;
                            });
                          }}
                        />
                        {k.name}
                        {k.floor_name ? <span className="text-fg-muted"> — {k.floor_name}</span> : null}
                      </label>
                    ))
                  )}
                </div>
              </div>
              {sgEditing ? (
                <div className="border-t border-bg-modal pt-4">
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full text-fg-red hover:bg-fg-red/10"
                    disabled={sgSaving || sgDeleting}
                    onClick={() => setSgDeleteConfirm(true)}
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete station group
                  </Button>
                </div>
              ) : null}
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={sgSaving || sgDeleting}
                onClick={() => handleSgModalOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={sgSaving || sgDeleting || sgKitchenIds.size < 2 || !sgName.trim()}
                onClick={async () => {
                  if (!token) return;
                  setSgSaving(true);
                  const payload = {
                    name: sgName.trim(),
                    routing_strategy: sgStrategy,
                    kitchen_ids: [...sgKitchenIds],
                  };
                  try {
                    if (sgEditing) {
                      await apiPut(`/api/station-groups/${sgEditing.id}`, payload, token);
                      showSuccess("Station group updated.");
                    } else {
                      await apiPost("/api/station-groups", payload, token);
                      showSuccess("Station group created.");
                    }
                    handleSgModalOpenChange(false);
                    await loadAll();
                  } catch (e) {
                    showError(
                      getApiErrorMessage(
                        e,
                        sgEditing ? "Could not update station group." : "Could not create station group."
                      )
                    );
                  } finally {
                    setSgSaving(false);
                  }
                }}
              >
                {sgSaving ? "Saving…" : "Save"}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmationModal
        open={sgDeleteConfirm && sgEditing != null}
        title="Delete station group?"
        description={sgEditing ? `Permanently delete "${sgEditing.name}"? This cannot be undone.` : ""}
        warning="If menu items are assigned to this group, reassign them in Menu before deleting."
        destructive
        confirmDisabled={sgDeleting}
        onCancel={() => setSgDeleteConfirm(false)}
        onConfirm={async () => {
          if (!token || !sgEditing) return;
          setSgDeleting(true);
          try {
            await apiDelete(`/api/station-groups/${sgEditing.id}`, token);
            showSuccess("Station group deleted.");
            handleSgModalOpenChange(false);
            await loadAll();
          } catch (e) {
            showError(getApiErrorMessage(e, "Could not delete station group."));
          } finally {
            setSgDeleting(false);
            setSgDeleteConfirm(false);
          }
        }}
      />

      {/* Mode switch confirmation */}
      <ConfirmationModal
        open={modeConfirm !== null}
        title="Change routing mode?"
        description={
          modeConfirm
            ? (() => {
                if (modeConfirm === "SINGULAR" && mode !== "SINGULAR") {
                  return "You are switching to Singular routing. The Main Kitchen stays active; every other active kitchen is turned off using the option below. New KOTs all go to the Main Kitchen until you change mode again.";
                }
                if (mode === "SINGULAR" && modeConfirm !== "SINGULAR") {
                  return "You are leaving Singular mode. Kitchens and menu items that were auto-managed for Singular will be restored where applicable.";
                }
                return `Switching to ${MODE_LABEL[modeConfirm]} changes how new KOTs are routed. Already printed or completed batches are not changed.`;
              })()
            : ""
        }
        warning={
          modeConfirm === "SINGULAR" && mode !== "SINGULAR"
            ? "Choose Redirect or Disable items for every non-main active kitchen before confirming."
            : modeConfirm && modeConfirm !== "SINGULAR" && activeKitchens.length <= 1
              ? "Only one active kitchen right now — after switching, add and assign more kitchens in Menu as needed."
              : undefined
        }
        extra={
          <div className="space-y-4 text-sm text-fg-muted">
            {modeConfirm === "SINGULAR" && mode !== "SINGULAR" ? (
              <div className="space-y-2 rounded border border-bg-modal p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-fg-white">Singular transition</p>
                <label className="flex cursor-pointer gap-2">
                  <input
                    type="radio"
                    name="singular-option"
                    className="mt-0.5"
                    checked={modeSwitchSingularOption === "REDIRECT"}
                    onChange={() => setModeSwitchSingularOption("REDIRECT")}
                  />
                  <span>
                    <span className="text-fg-white">Redirect</span> — deactivate extra kitchens and point their fallback
                    to the Main Kitchen so assigned items keep working.
                  </span>
                </label>
                <label className="flex cursor-pointer gap-2">
                  <input
                    type="radio"
                    name="singular-option"
                    className="mt-0.5"
                    checked={modeSwitchSingularOption === "DISABLE_ITEMS"}
                    onChange={() => setModeSwitchSingularOption("DISABLE_ITEMS")}
                  />
                  <span>
                    <span className="text-fg-white">Disable items</span> — deactivate extra kitchens and turn off their
                    assigned menu items until you switch modes or reactivate kitchens manually.
                  </span>
                </label>
              </div>
            ) : null}
            <label className="flex cursor-pointer items-start gap-2 text-xs">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0 rounded border border-bg-modal bg-bg-page accent-accent"
                checked={modeCancelOutstandingOrders}
                onChange={(e) => setModeCancelOutstandingOrders(e.target.checked)}
              />
              <span>
                <span className="font-medium text-fg-yellow">Cancel outstanding branch orders</span> (pending, in
                process, or completed) if the server blocks this change. Only check this when you intentionally want to
                clear work in progress.
              </span>
            </label>
          </div>
        }
        destructive
        confirmDisabled={modeSaving}
        onCancel={() => {
          setModeConfirm(null);
          setModeCancelOutstandingOrders(false);
        }}
        onConfirm={() => void confirmModeChange()}
      />

      {/* Create / Edit modal */}
      <Dialog.Root
        open={createOpen || editing !== null}
        onOpenChange={(o) => {
          if (!o) {
            closeForm();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">
              {editing ? "Edit Kitchen" : "Add Kitchen"}
            </Dialog.Title>
            <div className="mt-4 space-y-4">
              <TextInput
                id="kitchen-name"
                label="Kitchen name"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                error={formErr ?? undefined}
                placeholder={mode === "UNIVERSAL" ? "e.g. Cold Kitchen" : "e.g. Ground Floor Kitchen"}
              />
              {floors.length === 0 ? (
                <p className="text-sm text-fg-yellow">No floors are set up for this branch. Add a floor in Branch Layout first.</p>
              ) : (
                <SelectInput
                  id="kitchen-floor"
                  label="Floor"
                  value={formFloorId}
                  onChange={(v) => setFormFloorId(v)}
                  options={floors.map((f) => ({
                    value: String(f.id),
                    label: f.is_default ? `${f.name} (default)` : f.name,
                  }))}
                  helperText="Required. Every kitchen belongs to a floor (used for layout and Floor Mode routing)."
                />
              )}
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={closeForm}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={formSaving}
                onClick={() => void (editing ? saveEdit() : saveCreate())}
              >
                {editing ? "Save Changes" : "Add Kitchen"}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Assign staff modal */}
      <Dialog.Root
        open={staffModal !== null}
        onOpenChange={(o) => {
          if (!o) {
            setStaffModal(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">
              Assign staff to {staffModal?.kitchen.name}
            </Dialog.Title>
            <p className="mt-1 text-xs text-fg-muted">
              Only Kitchen Staff are listed. Selecting a member already assigned elsewhere will move them.
            </p>
            <div className="mt-4 max-h-[60vh] space-y-1 overflow-y-auto pr-1">
              {(staffModal?.rows ?? []).length === 0 ? (
                <p className="py-8 text-center text-sm text-fg-muted">
                  No active Kitchen Staff in this branch.
                </p>
              ) : (
                (staffModal?.rows ?? []).map((u) => {
                  const checked = staffSelected.has(u.id);
                  const otherKitchen =
                    u.current_kitchen_name && u.kitchen_id !== staffModal?.kitchen.id ? u.current_kitchen_name : null;
                  return (
                    <label
                      key={u.id}
                      className={cn(
                        "flex cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-bg-card/60",
                        checked && "bg-bg-card/40"
                      )}
                    >
                      <input
                        type="checkbox"
                        className="mt-1 h-4 w-4 shrink-0 rounded border border-bg-modal bg-bg-page accent-accent"
                        checked={checked}
                        onChange={() => toggleStaffSelected(u.id)}
                      />
                      <span>
                        <span className="block font-medium text-fg-white">{u.name}</span>
                        <span className="block text-xs text-fg-muted">
                          @{u.username}
                          {otherKitchen ? ` • currently on ${otherKitchen}` : ""}
                        </span>
                      </span>
                    </label>
                  );
                })
              )}
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setStaffModal(null)}>
                Cancel
              </Button>
              <Button type="button" disabled={staffSaving} onClick={() => void saveStaffAssignment()}>
                Save Assignment
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Deactivate */}
      <ConfirmationModal
        open={deactivateTarget !== null}
        title={`Deactivate ${deactivateTarget?.name ?? "kitchen"}?`}
        description="This kitchen will stop receiving new KOTs and remains in your list as inactive until you reactivate it. Choose how items assigned here should behave, and update any kitchens that currently fall back to this one."
        warning={
          deactivateImpact && deactivateImpact.affected_items_count > 0
            ? `${deactivateImpact.affected_items_count} menu item${
                deactivateImpact.affected_items_count === 1 ? "" : "s"
              } list this kitchen as primary.`
            : undefined
        }
        extra={
          deactivateLoading ? (
            <p className="text-sm text-fg-muted">Loading deactivation options…</p>
          ) : deactivateImpact ? (
            <div className="space-y-4 text-sm text-fg-muted">
              {deactivateImpact.chained_kitchens.length > 0 ? (
                <div className="space-y-2 rounded border border-fg-yellow/30 bg-fg-yellow/5 p-3">
                  <p className="text-xs font-medium text-fg-yellow">
                    These kitchens currently fall back to the one you are deactivating — pick a new active fallback for
                    each:
                  </p>
                  <ul className="space-y-2">
                    {deactivateImpact.chained_kitchens.map((ch) => (
                      <li key={ch.id} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
                        <span className="min-w-0 shrink text-fg-white">{ch.name}</span>
                        <select
                          className="h-9 w-full min-w-0 flex-1 rounded-md border border-bg-modal bg-bg-page px-2 text-sm text-fg-white sm:max-w-xs"
                          value={deactivateChainPick[ch.id] ?? ""}
                          onChange={(e) =>
                            setDeactivateChainPick((prev) => ({ ...prev, [ch.id]: e.target.value }))
                          }
                        >
                          <option value="" disabled>
                            Select kitchen…
                          </option>
                          {deactivateImpact.available_fallback_kitchens
                            .filter((opt) => opt.id !== deactivateTarget?.id)
                            .map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.name}
                              </option>
                            ))}
                        </select>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="space-y-2">
                <p className="text-xs font-medium uppercase tracking-wide text-fg-white">Items on this kitchen</p>
                <label className="flex cursor-pointer gap-2">
                  <input
                    type="radio"
                    name="deactivate-option"
                    className="mt-0.5"
                    checked={deactivateOption === "REDIRECT"}
                    onChange={() => setDeactivateOption("REDIRECT")}
                  />
                  <span>
                    <span className="text-fg-white">Redirect KOTs</span> — keep items as-is; tickets print to a fallback
                    kitchen you choose until you reassign items or reactivate this kitchen.
                  </span>
                </label>
                <label className="flex cursor-pointer gap-2">
                  <input
                    type="radio"
                    name="deactivate-option"
                    className="mt-0.5"
                    checked={deactivateOption === "DISABLE_ITEMS"}
                    onChange={() => setDeactivateOption("DISABLE_ITEMS")}
                  />
                  <span>
                    <span className="text-fg-white">Disable items</span> — turn off menu items assigned here (they can be
                    restored when this kitchen is reactivated).
                  </span>
                </label>
              </div>
              {deactivateOption === "REDIRECT" ? (
                <div>
                  <Label className="text-fg-muted">Fallback kitchen</Label>
                  <select
                    className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white"
                    value={deactivateFallbackId}
                    onChange={(e) => setDeactivateFallbackId(e.target.value)}
                  >
                    <option value="" disabled>
                      Select kitchen…
                    </option>
                    {deactivateImpact.available_fallback_kitchens
                      .filter((opt) => opt.id !== deactivateTarget?.id)
                      .map((opt) => (
                        <option key={opt.id} value={String(opt.id)}>
                          {opt.name}
                        </option>
                      ))}
                  </select>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-fg-muted">Could not load deactivation details.</p>
          )
        }
        destructive
        confirmDisabled={busyAction || deactivateLoading || !deactivateImpact}
        onCancel={() => setDeactivateTarget(null)}
        onConfirm={() => void submitDeactivate()}
      />

      {/* Reactivate */}
      <ConfirmationModal
        open={reactivateTarget !== null}
        title={`Reactivate ${reactivateTarget?.name ?? "kitchen"}?`}
        description="This kitchen will receive new KOTs again. Menu items that were automatically disabled together with this kitchen will be turned back on."
        onCancel={() => setReactivateTarget(null)}
        onConfirm={() => void doReactivate()}
      />

      {/* Delete */}
      <ConfirmationModal
        open={deleteTarget !== null}
        title={`Delete ${deleteTarget?.name ?? "kitchen"}?`}
        description="This permanently deletes the kitchen. Only kitchens with no order history and no assigned items can be deleted."
        destructive
        confirmDisabled={busyAction}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void doDelete()}
      />

      {/* Blocked info */}
      <InfoModal
        open={blockedOpen !== null}
        title={blockedOpen?.title ?? ""}
        message={blockedOpen?.message ?? ""}
        onClose={() => setBlockedOpen(null)}
      />

      {menuKitchen && menuFixedStyle
        ? createPortal(
            <div
              ref={menuPortalRef}
              role="menu"
              className="fixed z-[300] w-44 rounded-md border border-bg-modal bg-bg-modal py-1 shadow-lg"
              style={{ top: menuFixedStyle.top, left: menuFixedStyle.left }}
            >
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-white hover:bg-bg-card"
                onClick={() => openEdit(menuKitchen)}
              >
                <Pencil className="h-3.5 w-3.5" /> Edit
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-white hover:bg-bg-card"
                onClick={() => void openStaffModal(menuKitchen)}
              >
                <UserCog className="h-3.5 w-3.5" /> Assign staff
              </button>
              {!menuKitchen.is_main ? (
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-white hover:bg-bg-card"
                  onClick={() => {
                    setActiveMenuId(null);
                    setDeactivateTarget(menuKitchen);
                  }}
                >
                  <AlertTriangle className="h-3.5 w-3.5" /> Deactivate
                </button>
              ) : null}
              {!menuKitchen.is_main ? (
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-red hover:bg-bg-card"
                  onClick={() => {
                    setActiveMenuId(null);
                    setDeleteTarget(menuKitchen);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </button>
              ) : null}
            </div>,
            document.body
          )
        : null}
    </section>
  );
};
