import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent,
  type SetStateAction,
} from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  GripVertical,
  MoreVertical,
  Plus,
  Trash2,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { IngredientMappingModal, type DraftRecipeIngredientLine } from "@renderer/components/menu/IngredientMappingModal";
import { ToggleSwitch } from "@renderer/components/forms/ToggleSwitch";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@renderer/components/ui/dropdown-menu";
import { ApiError, apiDelete, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { subscribeRealtimeEvent } from "@renderer/lib/realtime";
import { cn } from "@renderer/lib/utils";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useUIStore } from "@renderer/stores/ui-store";

interface MenuCategory {
  id: number;
  name: string;
  sortOrder: number;
  isActive: boolean;
  itemCount: number;
  totalItemCount: number;
}

interface MenuVariant {
  id: number;
  itemId: number;
  name: string;
  price: number;
  isActive: boolean;
  sortOrder: number;
  hasRecipe: boolean;
}

interface MenuModifier {
  id: number;
  itemId: number;
  name: string;
  price: number;
  isActive: boolean;
}

interface MenuItemRow {
  id: number;
  categoryId: number;
  name: string;
  isTaxable: boolean;
  showInMenu: boolean;
  isActive: boolean;
  sortOrder: number;
  incomplete: boolean;
  incompleteReason: "NO_VARIANTS" | "NO_ACTIVE_VARIANTS" | null;
  variants: MenuVariant[];
  modifiers: MenuModifier[];
  /** Sprint 28/29 — destination kitchen or station group for KOT routing. */
  kitchenId?: number | null;
  stationGroupId?: number | null;
}

interface StationGroupSummary {
  id: number;
  name: string;
  routing_strategy: string;
  is_active: boolean;
  members: { kitchen_id: number; kitchen_name: string }[];
}

type KitchenMode = "SINGULAR" | "FLOOR_LOCKED" | "UNIVERSAL";

interface KitchenSummary {
  id: number;
  name: string;
  mode: KitchenMode;
  is_active: boolean;
  floor_name?: string | null;
}

const itemRoutingSelectValue = (item: Pick<MenuItemRow, "kitchenId" | "stationGroupId">): string => {
  if (item.stationGroupId != null && item.stationGroupId > 0) return `g:${item.stationGroupId}`;
  if (item.kitchenId != null && item.kitchenId > 0) return `k:${item.kitchenId}`;
  return "";
};

const isMenuItemUnassigned = (item: MenuItemRow): boolean =>
  item.isActive &&
  (item.kitchenId == null || item.kitchenId === 0) &&
  (item.stationGroupId == null || item.stationGroupId === 0);

const formatRoutingStrategyLabel = (strategy: string): string => {
  const labels: Record<string, string> = {
    ROUND_ROBIN: "Round Robin",
    LEAST_LOADED: "Least Loaded",
    MANUAL: "Manual",
  };
  return labels[strategy] ?? strategy.replace(/_/g, " ");
};

const stationGroupOptionLabel = (g: StationGroupSummary): string =>
  `${g.name} — ${formatRoutingStrategyLabel(g.routing_strategy)}`;

const applyRoutingValueToPatchBody = (value: string): Record<string, unknown> => {
  if (value.startsWith("g:")) {
    return { station_group_id: Number.parseInt(value.slice(2), 10) };
  }
  const kid = value.startsWith("k:") ? Number.parseInt(value.slice(2), 10) : Number.parseInt(value, 10);
  return { kitchen_id: kid };
};

function ItemRoutingSelect({
  id,
  value,
  onChange,
  branchKitchens,
  stationGroups,
  kitchenMode,
  className,
  disabled,
  placeholder = "Assign…",
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  branchKitchens: KitchenSummary[];
  stationGroups: StationGroupSummary[];
  kitchenMode: KitchenMode;
  className?: string;
  disabled?: boolean;
  placeholder?: string;
}): JSX.Element {
  return (
    <select
      id={id}
      className={className}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="" disabled>
        {placeholder}
      </option>
      {branchKitchens.length > 0 ? (
        <optgroup label="Kitchens">
          {branchKitchens.map((k) => (
            <option key={`k-${k.id}`} value={`k:${k.id}`} className={!k.is_active ? "text-fg-muted" : undefined}>
              {k.name}
              {k.floor_name && kitchenMode === "FLOOR_LOCKED" ? ` — ${k.floor_name}` : ""}
              {!k.is_active ? " — Inactive" : ""}
            </option>
          ))}
        </optgroup>
      ) : null}
      {stationGroups.length > 0 ? (
        <optgroup label="Station Groups">
          {stationGroups.map((g) => (
            <option key={`g-${g.id}`} value={`g:${g.id}`}>
              {stationGroupOptionLabel(g)}
            </option>
          ))}
        </optgroup>
      ) : null}
    </select>
  );
}

const formatMoney = (symbol: string, paise: number): string => {
  const v = paise / 100;
  const s = Number.isInteger(v) ? v.toFixed(0) : v.toFixed(2);
  return `${symbol}${s}`;
};

function useDebounced<T>(value: T, ms: number): T {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setD(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return d;
}

function InlineSaveStatus({ saving, saved }: { saving: boolean; saved: boolean }): JSX.Element {
  if (saving) {
    return <span className="text-xs text-fg-muted">Saving…</span>;
  }
  if (saved) {
    return <span className="text-xs text-fg-green">Saved</span>;
  }
  return <span className="w-10 shrink-0" />;
}

function DebouncedTextRow({
  fieldKey,
  initial,
  disabled,
  onSave,
  className,
}: {
  fieldKey: string;
  initial: string;
  disabled?: boolean;
  onSave: (v: string) => Promise<void>;
  className?: string;
}): JSX.Element {
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const lastSaved = useRef(initial);
  const blurTimer = useRef<number | null>(null);

  useEffect(() => {
    setValue(initial);
    lastSaved.current = initial;
  }, [initial, fieldKey]);

  const flush = useCallback(async () => {
    const trimmed = value.trim();
    if (trimmed === lastSaved.current.trim()) {
      return;
    }
    setSaving(true);
    try {
      await onSave(trimmed);
      lastSaved.current = trimmed;
      setValue(trimmed);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1200);
    } catch (e: unknown) {
      setValue(lastSaved.current);
      throw e;
    } finally {
      setSaving(false);
    }
  }, [onSave, value]);

  const onBlur = (): void => {
    blurTimer.current = window.setTimeout(() => {
      void flush().catch(() => {});
    }, 500);
  };

  const onFocus = (): void => {
    if (blurTimer.current !== null) {
      window.clearTimeout(blurTimer.current);
      blurTimer.current = null;
    }
  };

  return (
    <div className={cn("flex min-w-0 flex-1 items-center gap-2", className)}>
      <Input
        value={value}
        disabled={disabled}
        onChange={(e) => setValue(e.target.value)}
        onBlur={onBlur}
        onFocus={onFocus}
        className="h-9 min-w-0 flex-1"
      />
      <InlineSaveStatus saving={saving} saved={saved} />
    </div>
  );
}

type NewItemDraftLine = { key: string; name: string; price: string };

const newDraftLineKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `d-${Date.now()}-${Math.random()}`;

function pickDefaultVariantForRecipe(item: MenuItemRow): MenuVariant | null {
  const list = [...item.variants].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const reg = list.find((v) => v.name.trim().toLowerCase() === "regular");
  return reg ?? list[0] ?? null;
}

function NewItemDraftCard({
  name,
  priceText,
  onNameChange,
  onPriceChange,
  extraVariants,
  onExtraVariantsChange,
  draftModifiers,
  onDraftModifiersChange,
  onSave,
  onCancel,
  currencySymbol,
  saving,
  token,
  kitchenMode,
  branchKitchens,
  stationGroups,
  newItemRoutingTarget,
  onRoutingTargetChange,
  newItemRecipeIngredients,
  onOpenRecipeConfigure,
  routingRequired,
  newItemIsTaxable,
  onNewItemIsTaxableChange,
}: {
  name: string;
  priceText: string;
  onNameChange: (v: string) => void;
  onPriceChange: (v: string) => void;
  extraVariants: NewItemDraftLine[];
  onExtraVariantsChange: Dispatch<SetStateAction<NewItemDraftLine[]>>;
  draftModifiers: NewItemDraftLine[];
  onDraftModifiersChange: Dispatch<SetStateAction<NewItemDraftLine[]>>;
  onSave: () => void;
  onCancel: () => void;
  currencySymbol: string;
  saving: boolean;
  token: string | null;
  kitchenMode: KitchenMode;
  branchKitchens: KitchenSummary[];
  stationGroups: StationGroupSummary[];
  newItemRoutingTarget: string;
  onRoutingTargetChange: (v: string) => void;
  newItemRecipeIngredients: DraftRecipeIngredientLine[] | null;
  onOpenRecipeConfigure: () => void;
  routingRequired: boolean;
  newItemIsTaxable: boolean;
  onNewItemIsTaxableChange: (on: boolean) => void;
}): JSX.Element {
  const patchLine = (
    list: NewItemDraftLine[],
    key: string,
    patch: Partial<Pick<NewItemDraftLine, "name" | "price">>
  ): NewItemDraftLine[] => list.map((row) => (row.key === key ? { ...row, ...patch } : row));

  const recipeMaterialNames = (newItemRecipeIngredients ?? [])
    .map((l) => l.name?.trim())
    .filter((n): n is string => Boolean(n && n.length > 0));

  const showRoutingRow =
    kitchenMode !== "SINGULAR" && (branchKitchens.length > 0 || stationGroups.length > 0);

  return (
    <div className="rounded-lg border border-accent/35 bg-bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bg-modal/60 pb-3">
        <h3 className="text-base font-semibold text-fg-white">New item</h3>
      </div>
      <div className="mt-4 space-y-5">
        <div>
          <Label htmlFor="new-item-name" className="text-fg-muted">
            Item name <span className="text-fg-red">*</span>
          </Label>
          <Input
            id="new-item-name"
            value={name}
            autoFocus
            placeholder="Item name"
            className="mt-1"
            onChange={(e) => onNameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                onCancel();
              }
            }}
          />
        </div>
        <div
          className={
            showRoutingRow
              ? "flex flex-col gap-4 sm:flex-row sm:items-stretch sm:gap-6"
              : "flex flex-col gap-1"
          }
        >
          <div className="min-w-0 flex-1">
            <Label htmlFor="new-item-price" className="text-fg-muted">
              Base price ({currencySymbol}) <span className="text-fg-red">*</span>
            </Label>
            <Input
              id="new-item-price"
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              placeholder="0"
              value={priceText}
              className="mt-1 max-w-xs"
              onChange={(e) => onPriceChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onSave();
                }
                if (e.key === "Escape") {
                  onCancel();
                }
              }}
            />
            <p className="mt-1 text-xs text-fg-muted">
              Creates the default variant <span className="text-fg-white">Regular</span> at this price for POS.
            </p>
          </div>
          {showRoutingRow ? (
            <div className="min-w-0 flex-1 sm:max-w-md">
              <Label htmlFor="new-item-routing" className="text-fg-yellow">
                Kitchen or station group
                {routingRequired ? (
                  <>
                    {" "}
                    <span className="text-fg-red">*</span>
                  </>
                ) : null}
              </Label>
              <ItemRoutingSelect
                id="new-item-routing"
                className="mt-1 h-9 w-full rounded-md border border-bg-modal bg-bg-page px-3 text-sm text-fg-white focus:outline-none focus:ring-2 focus:ring-accent"
                value={newItemRoutingTarget}
                onChange={onRoutingTargetChange}
                branchKitchens={branchKitchens}
                stationGroups={stationGroups}
                kitchenMode={kitchenMode}
                placeholder="Select routing…"
              />
            </div>
          ) : null}
        </div>

        <div className="border-t border-bg-modal/50 pt-4">
          <ToggleSwitch
            id="new-item-taxable"
            label="Taxable item"
            checked={newItemIsTaxable}
            onCheckedChange={onNewItemIsTaxableChange}
          />
          <p className="mt-1 text-xs text-fg-muted">GST will be applied to this item at the configured rate.</p>
        </div>

        <div className="border-t border-bg-modal/50 pt-4">
          <div className="space-y-2">
            {extraVariants.map((row) => (
              <div key={row.key} className="flex flex-wrap items-center gap-2 rounded border border-bg-modal/60 p-2">
                <Input
                  placeholder="Variant name"
                  value={row.name}
                  className="max-w-[10rem] flex-1 sm:max-w-xs"
                  onChange={(e) => onExtraVariantsChange((prev) => patchLine(prev, row.key, { name: e.target.value }))}
                />
                <span className="text-sm text-fg-muted">{currencySymbol}</span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  placeholder="Price"
                  value={row.price}
                  className="w-24"
                  onChange={(e) => onExtraVariantsChange((prev) => patchLine(prev, row.key, { price: e.target.value }))}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="text-fg-red"
                  aria-label="Remove variant row"
                  onClick={() => onExtraVariantsChange((prev) => prev.filter((r) => r.key !== row.key))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <button
              type="button"
              className="text-sm font-medium text-accent hover:underline"
              onClick={() => onExtraVariantsChange((prev) => [...prev, { key: newDraftLineKey(), name: "", price: "" }])}
            >
              + Add variant
            </button>
          </div>
        </div>

        <div className="border-t border-bg-modal/50 pt-4">
          <div className="space-y-2">
            {draftModifiers.map((row) => (
              <div key={row.key} className="flex flex-wrap items-center gap-2 rounded border border-bg-modal/60 p-2">
                <Input
                  placeholder="Modifier name"
                  value={row.name}
                  className="max-w-[10rem] flex-1 sm:max-w-xs"
                  onChange={(e) => onDraftModifiersChange((prev) => patchLine(prev, row.key, { name: e.target.value }))}
                />
                <span className="text-sm text-fg-muted">{currencySymbol}</span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  placeholder="0 = free"
                  value={row.price}
                  className="w-28"
                  onChange={(e) => onDraftModifiersChange((prev) => patchLine(prev, row.key, { price: e.target.value }))}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="text-fg-red"
                  aria-label="Remove modifier row"
                  onClick={() => onDraftModifiersChange((prev) => prev.filter((r) => r.key !== row.key))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <button
              type="button"
              className="text-sm font-medium text-accent hover:underline"
              onClick={() => onDraftModifiersChange((prev) => [...prev, { key: newDraftLineKey(), name: "", price: "0" }])}
            >
              + Add modifier
            </button>
          </div>
        </div>

        <div className="border-t border-bg-modal/50 pt-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-4">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!token}
              className="h-auto shrink-0 px-0 py-0 text-sm font-medium text-[#d24343cf] hover:bg-transparent hover:text-[#d24343cf] hover:underline"
              onClick={() => onOpenRecipeConfigure()}
            >
              Configure recipe
            </Button>
            {recipeMaterialNames.length > 0 ? (
              <p className="min-w-0 flex-1 text-xs leading-relaxed text-fg-muted">{recipeMaterialNames.join(" · ")}</p>
            ) : (
              <p className="min-w-0 flex-1 text-xs text-fg-muted">Optional — applies to the default variant when you save.</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 border-t border-bg-modal/50 pt-4">
          <Button type="button" className="bg-accent text-bg-page hover:brightness-110" disabled={saving} onClick={() => onSave()}>
            {saving ? "Saving…" : "Save item"}
          </Button>
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onCancel()}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}

function DebouncedPriceRow({
  fieldKey,
  initialPaise,
  disabled,
  onSavePaise,
  currencySymbol,
  allowZero,
}: {
  fieldKey: string;
  initialPaise: number;
  disabled?: boolean;
  onSavePaise: (paise: number) => Promise<void>;
  currencySymbol: string;
  allowZero: boolean;
}): JSX.Element {
  const [text, setText] = useState(() => (initialPaise / 100).toString());
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const lastPaise = useRef(initialPaise);
  const blurTimer = useRef<number | null>(null);

  useEffect(() => {
    const t = (initialPaise / 100).toString();
    setText(t);
    lastPaise.current = initialPaise;
  }, [initialPaise, fieldKey]);

  const flush = useCallback(async () => {
    const n = Number.parseFloat(text.replace(/,/g, ""));
    if (!Number.isFinite(n) || n < 0 || (!allowZero && n <= 0)) {
      setText((lastPaise.current / 100).toString());
      return;
    }
    const paise = Math.round(n * 100);
    if (allowZero && paise < 0) {
      return;
    }
    if (!allowZero && paise <= 0) {
      setText((lastPaise.current / 100).toString());
      return;
    }
    if (paise === lastPaise.current) {
      return;
    }
    setSaving(true);
    try {
      await onSavePaise(paise);
      lastPaise.current = paise;
      setText((paise / 100).toString());
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1200);
    } catch {
      setText((lastPaise.current / 100).toString());
    } finally {
      setSaving(false);
    }
  }, [allowZero, onSavePaise, text]);

  const onBlur = (): void => {
    blurTimer.current = window.setTimeout(() => {
      void flush();
    }, 500);
  };

  const onFocus = (): void => {
    if (blurTimer.current !== null) {
      window.clearTimeout(blurTimer.current);
      blurTimer.current = null;
    }
  };

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span className="shrink-0 text-sm text-fg-muted">{currencySymbol}</span>
      <Input
        type="number"
        min={allowZero ? 0 : 0.01}
        step="0.01"
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={onBlur}
        onFocus={onFocus}
        className="h-9 w-28 min-w-[7rem]"
      />
      <InlineSaveStatus saving={saving} saved={saved} />
    </div>
  );
}

export const MenuPage = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const addToast = useUIStore((s) => s.addToast);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol) ?? "₹";

  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [items, setItems] = useState<MenuItemRow[]>([]);
  const [loadingCats, setLoadingCats] = useState(true);
  const [loadingItems, setLoadingItems] = useState(false);
  const [panelSaveState, setPanelSaveState] = useState<"idle" | "saving" | "saved">("idle");

  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [editingCategoryId, setEditingCategoryId] = useState<number | null>(null);
  const [editCategoryName, setEditCategoryName] = useState("");

  const [addingItem, setAddingItem] = useState(false);
  const [newItemName, setNewItemName] = useState("");
  const [newItemPrice, setNewItemPrice] = useState("");
  const [newItemSaving, setNewItemSaving] = useState(false);
  const [newItemExtraVariants, setNewItemExtraVariants] = useState<NewItemDraftLine[]>([]);
  const [newItemDraftModifiers, setNewItemDraftModifiers] = useState<NewItemDraftLine[]>([]);
  const [newItemRoutingTarget, setNewItemRoutingTarget] = useState<string>("");
  const [newItemRecipeModalOpen, setNewItemRecipeModalOpen] = useState(false);
  const [newItemRecipeIngredients, setNewItemRecipeIngredients] = useState<DraftRecipeIngredientLine[] | null>(null);
  const [newItemIsTaxable, setNewItemIsTaxable] = useState(true);

  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search.trim().toLowerCase(), 300);

  const [expandedItemId, setExpandedItemId] = useState<number | null>(null);

  const [bulkMode, setBulkMode] = useState<"none" | "availability">("none");
  const [selectedItemIds, setSelectedItemIds] = useState<Set<number>>(() => new Set());

  const [bulkPriceOpen, setBulkPriceOpen] = useState(false);
  const [bulkPriceType, setBulkPriceType] = useState<"PERCENTAGE_INCREASE" | "PERCENTAGE_DECREASE" | "FLAT_INCREASE">(
    "PERCENTAGE_INCREASE"
  );
  const [bulkPriceValue, setBulkPriceValue] = useState("");
  const [bulkPriceSelection, setBulkPriceSelection] = useState<Set<number>>(() => new Set());

  const [confirm, setConfirm] = useState<{
    title: string;
    description: string;
    destructive?: boolean;
    onConfirm: () => void | Promise<void>;
  } | null>(null);

  const [recipeModal, setRecipeModal] = useState<{
    variantId: number;
    itemName: string;
    variantName: string;
    siblingVariants: { id: number; name: string }[];
  } | null>(null);
  const [modifierModal, setModifierModal] = useState<{
    modifierId: number;
    itemName: string;
    modifierName: string;
  } | null>(null);
  const [modifierIngredientCounts, setModifierIngredientCounts] = useState<Record<number, number>>({});
  const [recipePreviewNonce, setRecipePreviewNonce] = useState(0);

  const [draftVariant, setDraftVariant] = useState<{ itemId: number; name: string; price: string } | null>(null);
  const [draftModifier, setDraftModifier] = useState<{ itemId: number; name: string; price: string } | null>(null);

  // Sprint 28 — kitchen routing context for the menu editor: the branch's mode
  // governs whether item kitchen pickers and the unassigned banner appear at all
  // (SINGULAR mode hides both because every item resolves to the same kitchen).
  const [kitchenMode, setKitchenMode] = useState<KitchenMode>("SINGULAR");
  const [branchKitchens, setBranchKitchens] = useState<KitchenSummary[]>([]);
  const [stationGroups, setStationGroups] = useState<StationGroupSummary[]>([]);
  const activeKitchensForBulk = useMemo(() => branchKitchens.filter((k) => k.is_active), [branchKitchens]);
  const newItemRoutingRequired =
    kitchenMode !== "SINGULAR" && (activeKitchensForBulk.length > 0 || stationGroups.length > 0);
  const beginAddItem = useCallback((): void => {
    setAddingItem(true);
    setNewItemRoutingTarget("");
    setNewItemRecipeIngredients(null);
    setNewItemRecipeModalOpen(false);
    setNewItemIsTaxable(true);
  }, []);
  const [bulkKitchenOpen, setBulkKitchenOpen] = useState(false);
  const [bulkKitchenSelection, setBulkKitchenSelection] = useState<Set<number>>(() => new Set());
  const [bulkKitchenTarget, setBulkKitchenTarget] = useState<string>("");

  const loadKitchenContext = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const [cfg, list, groups] = await Promise.all([
        apiGet<{ mode: KitchenMode }>("/api/kitchens/config", token),
        apiGet<{ kitchens: KitchenSummary[] }>("/api/kitchens", token),
        apiGet<{ station_groups: StationGroupSummary[] }>("/api/station-groups", token),
      ]);
      setKitchenMode(cfg.mode);
      setBranchKitchens(list.kitchens);
      setStationGroups((groups.station_groups ?? []).filter((g) => g.is_active));
    } catch {
      // Best-effort — menu still works if kitchens API is unavailable; we just
      // hide the kitchen pickers and warning banner.
    }
  }, [token]);

  const loadCategories = useCallback(async () => {
    if (!token) {
      return;
    }
    setLoadingCats(true);
    try {
      const data = await apiGet<MenuCategory[]>("/api/menu/categories", token);
      setCategories(data);
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Could not load categories."));
    } finally {
      setLoadingCats(false);
    }
  }, [addToast, token]);

  const loadItems = useCallback(
    async (categoryId: number) => {
      if (!token) {
        return;
      }
      setLoadingItems(true);
      try {
        const data = await apiGet<MenuItemRow[]>(`/api/menu/items?category_id=${categoryId}`, token);
        setItems(data);
      } catch (e: unknown) {
        addToast("error", getApiErrorMessage(e, "Could not load items."));
      } finally {
        setLoadingItems(false);
      }
    },
    [addToast, token]
  );

  useEffect(() => {
    void loadCategories();
    void loadKitchenContext();
  }, [loadCategories, loadKitchenContext]);

  /** Sprint 18 — MENU_CHANGED socket audit: refresh admin menu editor when another device edits menu. */
  useEffect(() => {
    return subscribeRealtimeEvent("MENU_CHANGED", () => {
      void loadCategories();
    });
  }, [loadCategories]);

  /** Sprint 28 — refresh kitchen context when another device changes mode/list. */
  useEffect(() => {
    return subscribeRealtimeEvent("KITCHEN_UPDATED", () => {
      void loadKitchenContext();
      if (selectedCategoryId !== null) {
        void loadItems(selectedCategoryId);
      }
    });
  }, [loadKitchenContext, loadItems, selectedCategoryId]);

  useEffect(() => {
    if (categories.length === 0) {
      setSelectedCategoryId(null);
      return;
    }
    setSelectedCategoryId((prev) => {
      if (prev !== null && categories.some((c) => c.id === prev)) {
        return prev;
      }
      return categories[0]?.id ?? null;
    });
  }, [categories]);

  useEffect(() => {
    if (selectedCategoryId === null) {
      setItems([]);
      return;
    }
    void loadItems(selectedCategoryId);
  }, [loadItems, selectedCategoryId]);

  useEffect(() => {
    setAddingItem(false);
    setNewItemName("");
    setNewItemPrice("");
    setNewItemExtraVariants([]);
    setNewItemDraftModifiers([]);
    setNewItemRoutingTarget("");
    setNewItemRecipeIngredients(null);
    setNewItemRecipeModalOpen(false);
    setNewItemIsTaxable(true);
  }, [selectedCategoryId]);

  const selectedCategory = useMemo(
    () => categories.find((c) => c.id === selectedCategoryId) ?? null,
    [categories, selectedCategoryId]
  );

  const filteredItems = useMemo(() => {
    if (!debouncedSearch) {
      return items;
    }
    return items.filter((it) => it.name.toLowerCase().includes(debouncedSearch));
  }, [debouncedSearch, items]);

  const variantSummary = (it: MenuItemRow): string => {
    const active = it.variants.filter((v) => v.isActive);
    const list = active.length > 0 ? active : it.variants;
    if (list.length === 0) {
      return "No variants";
    }
    if (list.length === 1) {
      return formatMoney(currencySymbol, list[0].price);
    }
    const prices = list.map((v) => v.price);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    return min === max
      ? `${formatMoney(currencySymbol, min)} · ${list.length} variants`
      : `${formatMoney(currencySymbol, min)} – ${formatMoney(currencySymbol, max)} · ${list.length} variants`;
  };

  const incompleteTooltip = (reason: MenuItemRow["incompleteReason"]): string => {
    if (reason === "NO_VARIANTS") {
      return "No variants added — not visible in POS.";
    }
    if (reason === "NO_ACTIVE_VARIANTS") {
      return "No active variants — not visible in POS.";
    }
    return "";
  };

  const runReorderCategories = async (nextIds: number[]): Promise<void> => {
    if (!token) {
      return;
    }
    setPanelSaveState("saving");
    try {
      const data = await apiPut<MenuCategory[]>("/api/menu/categories/reorder", { ids: nextIds }, token);
      setCategories(data);
      setPanelSaveState("saved");
      window.setTimeout(() => setPanelSaveState("idle"), 1500);
    } catch (e: unknown) {
      setPanelSaveState("idle");
      addToast("error", getApiErrorMessage(e, "Could not save order."));
      void loadCategories();
    }
  };

  const moveCategory = (index: number, dir: -1 | 1): void => {
    const next = [...categories];
    const j = index + dir;
    if (j < 0 || j >= next.length) {
      return;
    }
    const tmp = next[index];
    next[index] = next[j]!;
    next[j] = tmp!;
    void runReorderCategories(next.map((c) => c.id));
  };

  const submitNewCategory = async (): Promise<void> => {
    const n = newCategoryName.trim();
    if (!n || !token) {
      return;
    }
    try {
      const created = await apiPost<MenuCategory>("/api/menu/categories", { name: n }, token);
      await loadCategories();
      setSelectedCategoryId(created.id);
      setAddingCategory(false);
      setNewCategoryName("");
      addToast("success", "Category created.");
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Could not create category."));
    }
  };

  const saveCategoryName = async (id: number, name: string): Promise<void> => {
    if (!token) {
      return;
    }
    await apiPut<MenuCategory>(`/api/menu/categories/${id}`, { name }, token);
    await loadCategories();
    setEditingCategoryId(null);
    addToast("success", "Category updated.");
  };

  const toggleCategoryActive = async (c: MenuCategory, enable: boolean): Promise<void> => {
    if (!token) {
      return;
    }
    await apiPut<MenuCategory>(`/api/menu/categories/${c.id}`, { is_active: enable }, token);
    await loadCategories();
    addToast("success", enable ? "Category enabled." : "Category disabled.");
  };

  const deleteCategory = async (id: number): Promise<void> => {
    if (!token) {
      return;
    }
    await apiDelete<{ deleted: boolean }>(`/api/menu/categories/${id}`, token);
    await loadCategories();
    addToast("success", "Category deleted.");
  };

  const cancelNewItem = useCallback((): void => {
    setAddingItem(false);
    setNewItemName("");
    setNewItemPrice("");
    setNewItemExtraVariants([]);
    setNewItemDraftModifiers([]);
    setNewItemRoutingTarget("");
    setNewItemRecipeIngredients(null);
    setNewItemRecipeModalOpen(false);
    setNewItemIsTaxable(true);
  }, []);

  const submitNewItem = async (): Promise<void> => {
    const n = newItemName.trim();
    const priceNum = Number.parseFloat(newItemPrice);
    if (!n || selectedCategoryId === null || !token) {
      addToast("error", "Enter an item name.");
      return;
    }
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      addToast("error", "Enter a valid base price greater than 0.");
      return;
    }

    const extraParsed: { name: string; price: number }[] = [];
    const seenNames = new Set<string>(["regular"]);
    for (const row of newItemExtraVariants) {
      const vn = row.name.trim();
      const rawP = row.price.trim();
      if (!vn && !rawP) {
        continue;
      }
      if (!vn || !rawP) {
        addToast("error", "Each extra variant needs both a name and a price.");
        return;
      }
      const p = Number.parseFloat(rawP);
      if (!Number.isFinite(p) || p <= 0) {
        addToast("error", `Variant "${vn}" needs a price greater than 0.`);
        return;
      }
      const lower = vn.toLowerCase();
      if (seenNames.has(lower)) {
        addToast("error", `Duplicate variant name "${vn}". Use a unique name (the default is already "Regular").`);
        return;
      }
      seenNames.add(lower);
      extraParsed.push({ name: vn, price: p });
    }

    const modsParsed: { name: string; pricePaise: number }[] = [];
    for (const row of newItemDraftModifiers) {
      const mn = row.name.trim();
      const rawP = row.price.trim();
      if (!mn && rawP === "") {
        continue;
      }
      if (!mn) {
        addToast("error", "Each modifier needs a name.");
        return;
      }
      const p = rawP === "" ? 0 : Number.parseFloat(rawP);
      if (!Number.isFinite(p) || p < 0) {
        addToast("error", `Modifier "${mn}" needs a valid price (0 or greater).`);
        return;
      }
      modsParsed.push({ name: mn, pricePaise: Math.round(p * 100) });
    }

    if (newItemRoutingRequired && !newItemRoutingTarget) {
      addToast("error", "Select a kitchen or station group for this item.");
      return;
    }

    setNewItemSaving(true);
    let createdItemId: number | null = null;
    try {
      const created = await apiPost<MenuItemRow>(
        "/api/menu/items",
        {
          category_id: selectedCategoryId,
          name: n,
          price: Math.round(priceNum * 100),
          is_taxable: newItemIsTaxable,
        },
        token
      );
      const itemId = created.id;
      createdItemId = itemId;
      const defaultVariant = pickDefaultVariantForRecipe(created);
      const defaultVariantId = defaultVariant?.id ?? null;

      for (const v of extraParsed) {
        await apiPost(`/api/menu/items/${itemId}/variants`, { name: v.name, price: Math.round(v.price * 100) }, token);
      }
      for (const m of modsParsed) {
        await apiPost(`/api/menu/items/${itemId}/modifiers`, { name: m.name, price: m.pricePaise }, token);
      }

      if (newItemRoutingTarget) {
        await apiPut(`/api/menu/items/${itemId}`, applyRoutingValueToPatchBody(newItemRoutingTarget), token);
      }

      if (newItemRecipeIngredients != null && newItemRecipeIngredients.length > 0 && defaultVariantId != null) {
        const apiIngredients = newItemRecipeIngredients.map((row) => ({
          ingredient_id: row.ingredient_id,
          internal_item_id: row.internal_item_id,
          quantity: row.quantity,
        }));
        await apiPut(`/api/menu/variants/${defaultVariantId}/recipe`, { ingredients: apiIngredients }, token);
      }

      cancelNewItem();
      setExpandedItemId(itemId);
      await loadItems(selectedCategoryId);
      await loadCategories();
      addToast("success", "Item saved and visible in POS.");
    } catch (e: unknown) {
      const msg = getApiErrorMessage(e, "Could not save item.");
      await loadItems(selectedCategoryId);
      await loadCategories();
      if (createdItemId !== null) {
        setExpandedItemId(createdItemId);
        cancelNewItem();
        addToast(
          "error",
          `${msg} The item was created — expand it below to finish kitchen assignment, recipe, or any variants or modifiers that did not save.`
        );
      } else {
        addToast("error", msg);
      }
    } finally {
      setNewItemSaving(false);
    }
  };

  const patchVariantInList = useCallback((variantId: number, patch: Partial<MenuVariant>) => {
    setItems((prev) =>
      prev.map((it) => ({
        ...it,
        variants: it.variants.map((v) => (v.id === variantId ? { ...v, ...patch } : v)),
      }))
    );
  }, []);

  const patchItem = async (id: number, body: Record<string, unknown>): Promise<void> => {
    if (!token || selectedCategoryId === null) {
      return;
    }
    await apiPut<MenuItemRow>(`/api/menu/items/${id}`, body, token);
    await loadItems(selectedCategoryId);
    await loadCategories();
  };

  const deleteItem = async (id: number): Promise<void> => {
    if (!token || selectedCategoryId === null) {
      return;
    }
    const res = await apiDelete<{ deleted?: boolean; softDeleted?: boolean }>(`/api/menu/items/${id}`, token);
    await loadItems(selectedCategoryId);
    await loadCategories();
    if (res.softDeleted) {
      addToast("success", "Item disabled — it has been used in past orders and cannot be permanently deleted.");
    } else {
      addToast("success", "Item deleted.");
    }
  };

  const openDisableCategory = (c: MenuCategory): void => {
    setConfirm({
      title: "Disable Category",
      description:
        "This category and all its items will be hidden from the POS ordering screen. Staff will not be able to add any of these items to new orders. All existing orders and historical records are unaffected.",
      onConfirm: async () => {
        setConfirm(null);
        await toggleCategoryActive(c, false);
      },
    });
  };

  const openEnableCategory = (c: MenuCategory): void => {
    setConfirm({
      title: "Enable Category",
      description: "This category will become visible again in the POS ordering screen.",
      onConfirm: async () => {
        setConfirm(null);
        await toggleCategoryActive(c, true);
      },
    });
  };

  const openDeleteCategory = (c: MenuCategory): void => {
    setConfirm({
      title: "Delete Category",
      description: "This category is empty and will be permanently deleted.",
      destructive: true,
      onConfirm: async () => {
        setConfirm(null);
        try {
          await deleteCategory(c.id);
        } catch (e: unknown) {
          addToast("error", getApiErrorMessage(e, "Could not delete category."));
        }
      },
    });
  };

  const enterBulkAvailability = (): void => {
    setBulkMode("availability");
    setSelectedItemIds(new Set(items.map((i) => i.id)));
  };

  const runBulkToggle = async (active: boolean): Promise<void> => {
    if (!token || selectedItemIds.size === 0) {
      return;
    }
    const ids = [...selectedItemIds];
    setConfirm({
      title: "Bulk Update Availability",
      description: `${ids.length} item(s) will be ${active ? "enabled" : "disabled"}.`,
      onConfirm: async () => {
        setConfirm(null);
        try {
          await apiPut<{ updated: number }>(
            "/api/menu/items/bulk-toggle",
            { item_ids: ids, active },
            token
          );
          if (selectedCategoryId !== null) {
            await loadItems(selectedCategoryId);
          }
          await loadCategories();
          addToast("success", `${ids.length} items updated.`);
          setBulkMode("none");
          setSelectedItemIds(new Set());
        } catch (e: unknown) {
          addToast("error", getApiErrorMessage(e, "Bulk update failed."));
        }
      },
    });
  };

  const openBulkPriceConfirm = (): void => {
    const n = Number.parseFloat(bulkPriceValue);
    if (!Number.isFinite(n) || n <= 0) {
      addToast("error", "Enter a valid positive value.");
      return;
    }
    const ids = [...bulkPriceSelection];
    if (ids.length === 0) {
      addToast("error", "Select at least one item.");
      return;
    }
    setConfirm({
      title: "Bulk Price Update",
      description: `Type: ${bulkPriceType.replace(/_/g, " ").toLowerCase()}, value: ${n}. ${ids.length} item(s) affected.`,
      onConfirm: async () => {
        setConfirm(null);
        if (!token || selectedCategoryId === null) {
          return;
        }
        try {
          const valuePayload =
            bulkPriceType === "FLAT_INCREASE" ? Math.round(n * 100) : n;
          await apiPut<{ variantsUpdated: number }>(
            "/api/menu/items/bulk-price",
            { item_ids: ids, type: bulkPriceType, value: valuePayload },
            token
          );
          await loadItems(selectedCategoryId);
          await loadCategories();
          addToast("success", `Prices updated for ${ids.length} items.`);
          setBulkPriceOpen(false);
          setBulkPriceSelection(new Set());
        } catch (e: unknown) {
          addToast("error", getApiErrorMessage(e, "Bulk price update failed."));
        }
      },
    });
  };

  const examplePreviewPrice = useMemo(() => {
    const n = Number.parseFloat(bulkPriceValue);
    if (!Number.isFinite(n) || n <= 0) {
      return null;
    }
    const base = 10000;
    let next = base;
    if (bulkPriceType === "PERCENTAGE_INCREASE") {
      next = Math.max(1, Math.round(base * (1 + n / 100)));
    } else if (bulkPriceType === "PERCENTAGE_DECREASE") {
      next = Math.max(1, Math.round(base * (1 - n / 100)));
    } else {
      next = Math.max(1, Math.round(base + n * 100));
    }
    return { from: base, to: next };
  }, [bulkPriceType, bulkPriceValue]);

  const toggleSelectAllItems = (): void => {
    if (selectedItemIds.size === filteredItems.length) {
      setSelectedItemIds(new Set());
    } else {
      setSelectedItemIds(new Set(filteredItems.map((i) => i.id)));
    }
  };

  if (loadingCats) {
    return (
      <div className="flex flex-1 items-center justify-center text-fg-muted">
        Loading menu…
      </div>
    );
  }

  if (categories.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 rounded-xl border border-bg-modal bg-bg-card/30 p-10">
        <UtensilsCrossed className="h-16 w-16 text-fg-yellow opacity-80" aria-hidden />
        <p className="max-w-md text-center text-fg-muted">
          No categories yet. Create your first category to get started.
        </p>
        <Button
          type="button"
          className="bg-accent text-bg-page hover:brightness-110"
          onClick={() => setAddingCategory(true)}
        >
          Create Category
        </Button>
        {addingCategory ? (
          <div className="flex items-center gap-2">
            <Input
              placeholder="Category name…"
              value={newCategoryName}
              autoFocus
              className="w-64"
              onChange={(e) => setNewCategoryName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  void submitNewCategory();
                }
                if (e.key === "Escape") {
                  setAddingCategory(false);
                  setNewCategoryName("");
                }
              }}
            />
            <Button type="button" size="icon" variant="secondary" onClick={() => void submitNewCategory()}>
              <Check className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={() => {
                setAddingCategory(false);
                setNewCategoryName("");
              }}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <aside className="flex w-72 shrink-0 flex-col overflow-hidden rounded-xl border border-bg-modal bg-bg-card">
        <div className="flex items-center justify-between border-b border-bg-modal px-3 py-3">
          <h2 className="text-sm font-semibold text-fg-yellow">Categories</h2>
          <div className="flex items-center gap-2">
            {panelSaveState === "saving" ? (
              <span className="text-xs text-fg-muted">Saving…</span>
            ) : panelSaveState === "saved" ? (
              <span className="text-xs text-fg-green">Saved</span>
            ) : null}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-8 w-8 text-fg-yellow"
              aria-label="Add category"
              onClick={() => {
                setAddingCategory(true);
                setNewCategoryName("");
              }}
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {addingCategory ? (
            <div className="flex items-center gap-1 border-b border-bg-modal/50 px-2 py-2">
              <Input
                placeholder="Category name…"
                value={newCategoryName}
                autoFocus
                className="h-9 flex-1 text-sm"
                onChange={(e) => setNewCategoryName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void submitNewCategory();
                  }
                  if (e.key === "Escape") {
                    setAddingCategory(false);
                    setNewCategoryName("");
                  }
                }}
              />
              <Button type="button" size="icon" variant="secondary" className="h-8 w-8 shrink-0" onClick={() => void submitNewCategory()}>
                <Check className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-8 w-8 shrink-0"
                onClick={() => {
                  setAddingCategory(false);
                  setNewCategoryName("");
                }}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : null}
          {categories.map((c, index) => {
            const selected = c.id === selectedCategoryId;
            const editing = editingCategoryId === c.id;
            return (
              <div
                key={c.id}
                className={cn(
                  "group flex items-center gap-1 border-b border-bg-modal/40 px-2 py-2 transition-colors hover:bg-bg-page/40",
                  selected && "border-l-2 border-l-accent bg-bg-page/50",
                  !c.isActive && "opacity-60"
                )}
              >
                <button
                  type="button"
                  className={cn(
                    "min-w-0 flex-1 text-left text-sm font-medium",
                    c.isActive ? "text-fg-white" : "text-fg-muted"
                  )}
                  onClick={() => setSelectedCategoryId(c.id)}
                >
                  {editing ? (
                    <Input
                      value={editCategoryName}
                      autoFocus
                      className="h-8 text-sm"
                      onChange={(e) => setEditCategoryName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          void saveCategoryName(c.id, editCategoryName.trim());
                        }
                        if (e.key === "Escape") {
                          setEditingCategoryId(null);
                        }
                      }}
                    />
                  ) : (
                    <span>
                      {c.name}
                      {!c.isActive ? <span className="ml-2 text-xs text-fg-muted">Disabled</span> : null}
                    </span>
                  )}
                </button>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    disabled={index === 0}
                    aria-label="Move up"
                    onClick={(e) => {
                      e.stopPropagation();
                      moveCategory(index, -1);
                    }}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    disabled={index === categories.length - 1}
                    aria-label="Move down"
                    onClick={(e) => {
                      e.stopPropagation();
                      moveCategory(index, 1);
                    }}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <ToggleSwitch
                    id={`cat-${c.id}`}
                    ariaLabel={`Category ${c.name} active`}
                    checked={c.isActive}
                    onCheckedChange={(on) => {
                      if (on) {
                        openEnableCategory(c);
                      } else {
                        openDisableCategory(c);
                      }
                    }}
                  />
                  {editing ? (
                    <>
                      <Button
                        type="button"
                        size="icon"
                        variant="secondary"
                        className="h-7 w-7"
                        onClick={() => void saveCategoryName(c.id, editCategoryName.trim())}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </Button>
                      <Button type="button" size="icon" variant="ghost" className="h-7 w-7" onClick={() => setEditingCategoryId(null)}>
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  ) : (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" size="icon" variant="ghost" className="h-7 w-7" aria-label="Category actions">
                          <MoreVertical className="h-3.5 w-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-[10rem]">
                        <DropdownMenuPrimitive.Item
                          className="cursor-pointer rounded px-2 py-2 text-sm outline-none hover:bg-bg-page"
                          onSelect={() => {
                            setEditingCategoryId(c.id);
                            setEditCategoryName(c.name);
                          }}
                        >
                          Edit Name
                        </DropdownMenuPrimitive.Item>
                        <DropdownMenuPrimitive.Item
                          className="cursor-pointer rounded px-2 py-2 text-sm outline-none hover:bg-bg-page"
                          onSelect={() => {
                            if (c.isActive) {
                              openDisableCategory(c);
                            } else {
                              openEnableCategory(c);
                            }
                          }}
                        >
                          {c.isActive ? "Disable" : "Enable"}
                        </DropdownMenuPrimitive.Item>
                        {c.totalItemCount === 0 ? (
                          <DropdownMenuPrimitive.Item
                            className="cursor-pointer rounded px-2 py-2 text-sm text-fg-red outline-none hover:bg-bg-page"
                            onSelect={() => openDeleteCategory(c)}
                          >
                            Delete
                          </DropdownMenuPrimitive.Item>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-bg-modal bg-bg-page">
        {selectedCategory === null ? (
          <div className="flex flex-1 items-center justify-center text-fg-muted">Select a category to view its items</div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-bg-modal px-4 py-4">
              <div>
                <h1 className="text-lg font-semibold text-fg-yellow">{selectedCategory.name}</h1>
                <p className="text-sm text-fg-muted">
                  {items.length} {items.length === 1 ? "item" : "items"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {items.length > 0 ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" variant="secondary" size="sm">
                        Bulk
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuPrimitive.Item
                        className="cursor-pointer rounded px-2 py-2 text-sm outline-none hover:bg-bg-card"
                        onSelect={() => enterBulkAvailability()}
                      >
                        Bulk Availability Toggle
                      </DropdownMenuPrimitive.Item>
                      <DropdownMenuPrimitive.Item
                        className="cursor-pointer rounded px-2 py-2 text-sm outline-none hover:bg-bg-card"
                        onSelect={() => {
                          setBulkPriceOpen(true);
                          setBulkPriceSelection(new Set(items.map((i) => i.id)));
                        }}
                      >
                        Bulk Price Update
                      </DropdownMenuPrimitive.Item>
                      {kitchenMode !== "SINGULAR" &&
                      (activeKitchensForBulk.length > 0 || stationGroups.length > 0) ? (
                        <DropdownMenuPrimitive.Item
                          className="cursor-pointer rounded px-2 py-2 text-sm outline-none hover:bg-bg-card"
                          onSelect={() => {
                            setBulkKitchenOpen(true);
                            setBulkKitchenSelection(new Set(items.map((i) => i.id)));
                            setBulkKitchenTarget("");
                          }}
                        >
                          Bulk Kitchen Assignment
                        </DropdownMenuPrimitive.Item>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
                <Input
                  placeholder="Search items…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="h-9 w-48"
                />
              </div>
            </div>

            {bulkMode === "availability" ? (
              <div className="flex flex-wrap items-center gap-3 border-b border-bg-modal bg-bg-card/40 px-4 py-2">
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={selectedItemIds.size === filteredItems.length && filteredItems.length > 0}
                    onChange={toggleSelectAllItems}
                  />
                  Select all
                </label>
                <span className="text-sm text-fg-muted">{selectedItemIds.size} selected</span>
                <Button type="button" size="sm" onClick={() => void runBulkToggle(true)}>
                  Enable Selected
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={() => void runBulkToggle(false)}>
                  Disable Selected
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setBulkMode("none");
                    setSelectedItemIds(new Set());
                  }}
                >
                  Cancel
                </Button>
              </div>
            ) : null}

            {kitchenMode !== "SINGULAR" && (branchKitchens.length > 0 || stationGroups.length > 0) ? (
              (() => {
                const unassigned = items.filter(isMenuItemUnassigned);
                if (unassigned.length === 0) {
                  return null;
                }
                return (
                  <div className="border-b border-fg-yellow/30 bg-fg-yellow/10 px-4 py-2 text-sm text-fg-yellow">
                    <span className="font-semibold">{unassigned.length}</span>{" "}
                    item{unassigned.length === 1 ? "" : "s"} in this category have no kitchen assigned. KOTs containing them will be rejected — assign each item below or use{" "}
                    <button
                      type="button"
                      className="underline hover:opacity-80"
                      onClick={() => {
                        setBulkKitchenOpen(true);
                        setBulkKitchenSelection(new Set(unassigned.map((u) => u.id)));
                        setBulkKitchenTarget("");
                      }}
                    >
                      Bulk Kitchen Assignment
                    </button>
                    .
                  </div>
                );
              })()
            ) : null}

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
              {loadingItems ? (
                <p className="text-fg-muted">Loading items…</p>
              ) : items.length === 0 && !addingItem ? (
                <div className="flex flex-col items-center gap-4 py-12 text-center">
                  <p className="text-fg-muted">No items in this category. Add your first item.</p>
                  <Button type="button" className="bg-accent text-bg-page hover:brightness-110" onClick={beginAddItem}>
                    Add Item
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {addingItem ? (
                    <NewItemDraftCard
                      name={newItemName}
                      priceText={newItemPrice}
                      onNameChange={setNewItemName}
                      onPriceChange={setNewItemPrice}
                      extraVariants={newItemExtraVariants}
                      onExtraVariantsChange={setNewItemExtraVariants}
                      draftModifiers={newItemDraftModifiers}
                      onDraftModifiersChange={setNewItemDraftModifiers}
                      onSave={() => void submitNewItem()}
                      onCancel={cancelNewItem}
                      currencySymbol={currencySymbol}
                      saving={newItemSaving}
                      token={token}
                      kitchenMode={kitchenMode}
                      branchKitchens={branchKitchens}
                      stationGroups={stationGroups}
                      newItemRoutingTarget={newItemRoutingTarget}
                      onRoutingTargetChange={setNewItemRoutingTarget}
                      newItemRecipeIngredients={newItemRecipeIngredients}
                      onOpenRecipeConfigure={() => setNewItemRecipeModalOpen(true)}
                      routingRequired={newItemRoutingRequired}
                      newItemIsTaxable={newItemIsTaxable}
                      onNewItemIsTaxableChange={setNewItemIsTaxable}
                    />
                  ) : null}
                  {filteredItems.length === 0 && items.length > 0 ? (
                    <p className="py-8 text-center text-fg-muted">No items match your search.</p>
                  ) : (
                    filteredItems.map((it) => (
                      <ItemCard
                        key={it.id}
                        item={it}
                        expanded={expandedItemId === it.id}
                        onExpandToggle={() => setExpandedItemId((prev) => (prev === it.id ? null : it.id))}
                        currencySymbol={currencySymbol}
                        token={token}
                        bulkMode={bulkMode}
                        bulkSelected={selectedItemIds.has(it.id)}
                        onBulkToggle={(on) => {
                          setSelectedItemIds((prev) => {
                            const n = new Set(prev);
                            if (on) {
                              n.add(it.id);
                            } else {
                              n.delete(it.id);
                            }
                            return n;
                          });
                        }}
                        onItemPatch={patchItem}
                        onItemDelete={deleteItem}
                        onReload={() => selectedCategoryId !== null && void loadItems(selectedCategoryId)}
                        onReloadCategories={loadCategories}
                        addToast={addToast}
                        draftVariant={draftVariant}
                        setDraftVariant={setDraftVariant}
                        draftModifier={draftModifier}
                        setDraftModifier={setDraftModifier}
                        onOpenRecipeForVariant={(v) =>
                          setRecipeModal({
                            variantId: v.id,
                            itemName: it.name,
                            variantName: v.name,
                            siblingVariants: it.variants.filter((x) => x.id !== v.id).map((x) => ({ id: x.id, name: x.name })),
                          })
                        }
                        onOpenModifierIngredientsFor={(m) =>
                          setModifierModal({ modifierId: m.id, itemName: it.name, modifierName: m.name })
                        }
                        modifierIngredientCounts={modifierIngredientCounts}
                        incompleteTooltip={incompleteTooltip(it.incompleteReason)}
                        variantSummary={variantSummary(it)}
                        kitchenMode={kitchenMode}
                        branchKitchens={branchKitchens}
                        stationGroups={stationGroups}
                        recipePreviewNonce={recipePreviewNonce}
                      />
                    ))
                  )}
                </div>
              )}
            </div>

            {items.length > 0 && !addingItem ? (
              <div className="border-t border-bg-modal p-4">
                <Button type="button" className="bg-accent text-bg-page hover:brightness-110" onClick={beginAddItem}>
                  Add Item
                </Button>
              </div>
            ) : null}
          </>
        )}
      </section>

      {bulkKitchenOpen ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-bg-modal/60 p-4">
          <div className="w-full max-w-lg rounded-lg border border-bg-modal bg-bg-card p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-fg-white">Bulk Kitchen Assignment</h3>
            <p className="mt-1 text-xs text-fg-muted">
              Reassign selected items to one kitchen or station group.
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <Label className="text-fg-muted">Target kitchen or station group</Label>
                <ItemRoutingSelect
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white"
                  value={bulkKitchenTarget}
                  onChange={setBulkKitchenTarget}
                  branchKitchens={activeKitchensForBulk}
                  stationGroups={stationGroups}
                  kitchenMode={kitchenMode}
                  placeholder="Select assignment…"
                />
              </div>
              <div className="max-h-48 space-y-2 overflow-y-auto rounded border border-bg-modal p-2">
                {items.map((it) => (
                  <label key={it.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={bulkKitchenSelection.has(it.id)}
                      onChange={() => {
                        setBulkKitchenSelection((prev) => {
                          const n = new Set(prev);
                          if (n.has(it.id)) {
                            n.delete(it.id);
                          } else {
                            n.add(it.id);
                          }
                          return n;
                        });
                      }}
                    />
                    <span>
                      {it.name}
                      {it.kitchenId == null && it.stationGroupId == null ? (
                        <span className="ml-1 rounded bg-fg-yellow/15 px-1 text-[10px] text-fg-yellow">unassigned</span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setBulkKitchenOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={!bulkKitchenTarget || bulkKitchenSelection.size === 0}
                onClick={async () => {
                  if (!token || !bulkKitchenTarget || bulkKitchenSelection.size === 0) {
                    return;
                  }
                  const body: Record<string, unknown> = {
                    item_ids: [...bulkKitchenSelection],
                    ...applyRoutingValueToPatchBody(bulkKitchenTarget),
                  };
                  try {
                    await apiPut("/api/menu/items/bulk-kitchen", body, token);
                    addToast("success", "Items reassigned.");
                    setBulkKitchenOpen(false);
                    setBulkKitchenSelection(new Set());
                    setBulkKitchenTarget("");
                    if (selectedCategoryId !== null) {
                      await loadItems(selectedCategoryId);
                    }
                  } catch (e) {
                    addToast("error", getApiErrorMessage(e, "Bulk assignment failed."));
                  }
                }}
              >
                Assign
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {bulkPriceOpen ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-bg-modal/60 p-4">
          <div className="w-full max-w-lg rounded-lg border border-bg-modal bg-bg-card p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-fg-white">Bulk Price Update</h3>
            <div className="mt-4 space-y-3">
              <div>
                <Label className="text-fg-muted">Update type</Label>
                <select
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white"
                  value={bulkPriceType}
                  onChange={(e) => setBulkPriceType(e.target.value as typeof bulkPriceType)}
                >
                  <option value="PERCENTAGE_INCREASE">Percentage Increase</option>
                  <option value="PERCENTAGE_DECREASE">Percentage Decrease</option>
                  <option value="FLAT_INCREASE">Flat Amount Increase</option>
                </select>
              </div>
              <div>
                <Label className="text-fg-muted">Value</Label>
                <Input
                  type="number"
                  className="mt-1"
                  value={bulkPriceValue}
                  onChange={(e) => setBulkPriceValue(e.target.value)}
                />
              </div>
              {examplePreviewPrice ? (
                <p className="text-sm text-fg-muted">
                  Example: a variant at {formatMoney(currencySymbol, examplePreviewPrice.from)} becomes{" "}
                  {formatMoney(currencySymbol, examplePreviewPrice.to)}.
                </p>
              ) : null}
              <div className="max-h-48 space-y-2 overflow-y-auto rounded border border-bg-modal p-2">
                {items.map((it) => (
                  <label key={it.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={bulkPriceSelection.has(it.id)}
                      onChange={() => {
                        setBulkPriceSelection((prev) => {
                          const n = new Set(prev);
                          if (n.has(it.id)) {
                            n.delete(it.id);
                          } else {
                            n.add(it.id);
                          }
                          return n;
                        });
                      }}
                    />
                    {it.name}
                  </label>
                ))}
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setBulkPriceOpen(false)}>
                Cancel
              </Button>
              <Button type="button" onClick={() => openBulkPriceConfirm()}>
                Confirm Update
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {confirm ? (
        <ConfirmationModal
          open
          title={confirm.title}
          description={confirm.description}
          destructive={confirm.destructive}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void Promise.resolve(confirm.onConfirm())}
        />
      ) : null}

      {recipeModal ? (
        <IngredientMappingModal
          open
          mode="variant_recipe"
          token={token}
          variantId={recipeModal.variantId}
          itemName={recipeModal.itemName}
          secondaryName={recipeModal.variantName}
          siblingVariants={recipeModal.siblingVariants}
          onClose={() => setRecipeModal(null)}
          onSaved={({ variantId, hasRecipe }) => {
            if (variantId != null && typeof hasRecipe === "boolean") {
              patchVariantInList(variantId, { hasRecipe });
            }
            setRecipePreviewNonce((n) => n + 1);
          }}
        />
      ) : null}
      {newItemRecipeModalOpen ? (
        <IngredientMappingModal
          open
          draftVariantRecipe
          mode="variant_recipe"
          token={token}
          itemName={newItemName.trim() || "New item"}
          secondaryName="Regular"
          initialDraftRecipe={newItemRecipeIngredients}
          onDraftRecipeSave={(ingredients) => {
            setNewItemRecipeIngredients(ingredients);
            setNewItemRecipeModalOpen(false);
          }}
          onClose={() => setNewItemRecipeModalOpen(false)}
          onSaved={() => {}}
        />
      ) : null}
      {modifierModal ? (
        <IngredientMappingModal
          open
          mode="modifier_ingredients"
          token={token}
          modifierId={modifierModal.modifierId}
          itemName={modifierModal.itemName}
          secondaryName={modifierModal.modifierName}
          onClose={() => setModifierModal(null)}
          onLoadedCounts={(id, count) => {
            setModifierIngredientCounts((prev) => ({ ...prev, [id]: count }));
          }}
          onSaved={({ modifierId, count }) => {
            if (modifierId != null) {
              setModifierIngredientCounts((prev) => ({ ...prev, [modifierId]: count }));
            }
          }}
        />
      ) : null}
    </div>
  );
};

interface ItemCardProps {
  item: MenuItemRow;
  expanded: boolean;
  onExpandToggle: () => void;
  currencySymbol: string;
  token: string | null;
  bulkMode: "none" | "availability";
  bulkSelected: boolean;
  onBulkToggle: (on: boolean) => void;
  onItemPatch: (id: number, body: Record<string, unknown>) => Promise<void>;
  onItemDelete: (id: number) => Promise<void>;
  onReload: () => void;
  onReloadCategories: () => Promise<void>;
  addToast: (type: "success" | "error" | "warning" | "info", message: string) => void;
  draftVariant: { itemId: number; name: string; price: string } | null;
  setDraftVariant: Dispatch<SetStateAction<{ itemId: number; name: string; price: string } | null>>;
  draftModifier: { itemId: number; name: string; price: string } | null;
  setDraftModifier: Dispatch<SetStateAction<{ itemId: number; name: string; price: string } | null>>;
  onOpenRecipeForVariant: (v: MenuVariant) => void;
  onOpenModifierIngredientsFor: (m: MenuModifier) => void;
  modifierIngredientCounts: Record<number, number>;
  incompleteTooltip: string;
  variantSummary: string;
  kitchenMode: KitchenMode;
  branchKitchens: KitchenSummary[];
  stationGroups: StationGroupSummary[];
  /** Increment after saving a variant recipe so cards refetch ingredient name previews. */
  recipePreviewNonce: number;
}

function ItemCard({
  item,
  expanded,
  onExpandToggle,
  currencySymbol,
  token,
  bulkMode,
  bulkSelected,
  onBulkToggle,
  onItemPatch,
  onItemDelete,
  onReload,
  onReloadCategories,
  addToast,
  draftVariant,
  setDraftVariant,
  draftModifier,
  setDraftModifier,
  onOpenRecipeForVariant,
  onOpenModifierIngredientsFor,
  modifierIngredientCounts,
  incompleteTooltip,
  variantSummary,
  kitchenMode,
  branchKitchens,
  stationGroups,
  recipePreviewNonce,
}: ItemCardProps): JSX.Element {
  const [taxSaving, setTaxSaving] = useState(false);
  const [taxSaved, setTaxSaved] = useState(false);
  const [menuSaving, setMenuSaving] = useState(false);
  const [menuSaved, setMenuSaved] = useState(false);
  const [routingSaving, setRoutingSaving] = useState(false);
  const [routingSaved, setRoutingSaved] = useState(false);
  const [confirm, setConfirm] = useState<{
    title: string;
    description: string;
    destructive?: boolean;
    onConfirm: () => void | Promise<void>;
  } | null>(null);

  const [variantRecipeNames, setVariantRecipeNames] = useState<Record<number, string[]>>({});
  const variantRecipeKey = useMemo(
    () => item.variants.map((v) => `${v.id}:${v.hasRecipe ? 1 : 0}`).join("|"),
    [item.variants]
  );

  useEffect(() => {
    if (!expanded || !token) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const withRecipe = item.variants.filter((v) => v.hasRecipe);
      if (withRecipe.length === 0) {
        if (!cancelled) {
          setVariantRecipeNames({});
        }
        return;
      }
      const results = await Promise.all(
        withRecipe.map(async (v) => {
          try {
            const data = await apiGet<{ recipe: { name: string }[] }>(`/api/menu/variants/${v.id}/recipe`, token);
            const names = (data.recipe ?? []).map((r) => r.name?.trim()).filter((n): n is string => Boolean(n));
            return [v.id, names] as const;
          } catch {
            return [v.id, []] as const;
          }
        })
      );
      if (cancelled) {
        return;
      }
      const next: Record<number, string[]> = {};
      for (const [id, names] of results) {
        next[id] = [...names];
      }
      setVariantRecipeNames(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [expanded, item.id, token, variantRecipeKey, recipePreviewNonce]);

  const showKitchenHeaderRow =
    kitchenMode !== "SINGULAR" && (branchKitchens.length > 0 || stationGroups.length > 0);
  const headerKitchen = branchKitchens.find((kk) => kk.id === item.kitchenId);
  const headerGroup = stationGroups.find((g) => g.id === item.stationGroupId);

  const moveVariant = async (v: MenuVariant, dir: -1 | 1): Promise<void> => {
    const list = [...item.variants].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    const i = list.findIndex((x) => x.id === v.id);
    const j = i + dir;
    if (!token || i < 0 || j < 0 || j >= list.length) {
      return;
    }
    const a = list[i]!;
    const b = list[j]!;
    try {
      await apiPut(`/api/menu/variants/${a.id}`, { sort_order: b.sortOrder }, token);
      await apiPut(`/api/menu/variants/${b.id}`, { sort_order: a.sortOrder }, token);
      onReload();
      await onReloadCategories();
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Could not reorder variants."));
    }
  };

  const saveVariantField = async (id: number, body: Record<string, unknown>): Promise<void> => {
    if (!token) {
      return;
    }
    await apiPut(`/api/menu/variants/${id}`, body, token);
    onReload();
    await onReloadCategories();
  };

  const saveModifierField = async (id: number, body: Record<string, unknown>): Promise<void> => {
    if (!token) {
      return;
    }
    await apiPut(`/api/menu/modifiers/${id}`, body, token);
    onReload();
    await onReloadCategories();
  };

  const addVariant = async (): Promise<void> => {
    if (!token || !draftVariant || draftVariant.itemId !== item.id) {
      return;
    }
    const name = draftVariant.name.trim();
    const price = Number.parseFloat(draftVariant.price);
    if (!name || !Number.isFinite(price) || price <= 0) {
      addToast("error", "Variant name and a price greater than 0 are required.");
      return;
    }
    try {
      await apiPost(`/api/menu/items/${item.id}/variants`, { name, price: Math.round(price * 100) }, token);
      setDraftVariant(null);
      onReload();
      await onReloadCategories();
      addToast("success", "Variant added.");
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Could not add variant."));
    }
  };

  const deleteVariant = async (v: MenuVariant): Promise<void> => {
    if (!token) {
      return;
    }
    setConfirm({
      title: "Delete Variant",
      description:
        "Are you sure you want to delete this variant? If it has been used in any orders, it will be disabled instead of permanently deleted.",
      destructive: true,
      onConfirm: async () => {
        setConfirm(null);
        try {
          const res = await apiDelete<{ deleted?: boolean; softDeleted?: boolean }>(`/api/menu/variants/${v.id}`, token);
          onReload();
          await onReloadCategories();
          if (res.softDeleted) {
            addToast("success", "Variant disabled — it has been used in past orders and cannot be permanently deleted.");
          } else {
            addToast("success", "Variant deleted.");
          }
        } catch (e: unknown) {
          addToast("error", getApiErrorMessage(e, "Could not delete variant."));
        }
      },
    });
  };

  const addModifier = async (): Promise<void> => {
    if (!token || !draftModifier || draftModifier.itemId !== item.id) {
      return;
    }
    const name = draftModifier.name.trim();
    const price = draftModifier.price === "" ? 0 : Number.parseFloat(draftModifier.price);
    if (!name || !Number.isFinite(price) || price < 0) {
      addToast("error", "Modifier name is required; price must be 0 or greater.");
      return;
    }
    try {
      await apiPost(`/api/menu/items/${item.id}/modifiers`, { name, price: Math.round(price * 100) }, token);
      setDraftModifier(null);
      onReload();
      await onReloadCategories();
      addToast("success", "Modifier added.");
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Could not add modifier."));
    }
  };

  const deleteModifier = async (m: MenuModifier): Promise<void> => {
    if (!token) {
      return;
    }
    setConfirm({
      title: "Delete Modifier",
      description:
        "Are you sure you want to delete this modifier? If it has been used in any orders, it will be disabled instead of permanently deleted.",
      destructive: true,
      onConfirm: async () => {
        setConfirm(null);
        try {
          const res = await apiDelete<{ deleted?: boolean; softDeleted?: boolean }>(`/api/menu/modifiers/${m.id}`, token);
          onReload();
          await onReloadCategories();
          if (res.softDeleted) {
            addToast("success", "Modifier disabled — it has been used in past orders and cannot be permanently deleted.");
          } else {
            addToast("success", "Modifier deleted.");
          }
        } catch (e: unknown) {
          addToast("error", getApiErrorMessage(e, "Could not delete modifier."));
        }
      },
    });
  };

  const rowClick = (e: MouseEvent): void => {
    const t = e.target as HTMLElement;
    if (t.closest("button") || t.closest("input") || t.closest('[role="switch"]')) {
      return;
    }
    onExpandToggle();
  };

  return (
    <>
      <div
        className={cn(
          "rounded-lg border border-bg-modal bg-bg-card p-3 transition-opacity",
          !item.isActive && "opacity-60"
        )}
      >
        <div className="flex cursor-pointer items-start gap-2" onClick={rowClick}>
          {bulkMode === "availability" ? (
            <input
              type="checkbox"
              className="mt-1"
              checked={bulkSelected}
              onChange={(e) => onBulkToggle(e.target.checked)}
              onClick={(e) => e.stopPropagation()}
            />
          ) : null}
          <div className="pt-0.5" onClick={(e) => e.stopPropagation()}>
            <ToggleSwitch
              id={`item-act-${item.id}`}
              ariaLabel="Item available"
              checked={item.isActive}
              onCheckedChange={async (on) => {
                try {
                  await onItemPatch(item.id, { is_active: on });
                  addToast("success", on ? "Item enabled." : "Item disabled.");
                } catch (e: unknown) {
                  addToast("error", getApiErrorMessage(e, "Could not update item."));
                }
              }}
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="truncate font-bold text-fg-white">{item.name}</span>
                {item.incomplete ? (
                  <span className="group relative inline-flex shrink-0">
                    <AlertTriangle className="h-4 w-4 text-orange-400" aria-hidden />
                    <span className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden w-56 rounded bg-bg-modal px-2 py-1 text-xs text-fg-white shadow group-hover:block">
                      {incompleteTooltip}
                    </span>
                  </span>
                ) : null}
              </div>
              {showKitchenHeaderRow && !expanded ? (
                <span
                  className={cn(
                    "max-w-[11rem] truncate rounded-md border px-2 py-1 text-[11px]",
                    isMenuItemUnassigned(item)
                      ? "border-fg-yellow/50 text-fg-yellow"
                      : "border-bg-modal text-fg-muted"
                  )}
                  title={
                    headerGroup
                      ? stationGroupOptionLabel(headerGroup)
                      : headerKitchen
                        ? headerKitchen.name
                        : "Unassigned"
                  }
                >
                  {headerGroup
                    ? stationGroupOptionLabel(headerGroup)
                    : headerKitchen
                      ? headerKitchen.name
                      : "Unassigned"}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-sm text-fg-muted">{variantSummary}</p>
            {showKitchenHeaderRow && (headerKitchen && !headerKitchen.is_active) ? (
              <p className="mt-0.5 text-[11px] leading-snug text-fg-muted">
                This kitchen is inactive. KOTs use the fallback kitchen until it is reactivated.
              </p>
            ) : null}
            {showKitchenHeaderRow && isMenuItemUnassigned(item) ? (
              <p className="mt-0.5 text-[11px] text-fg-yellow">No kitchen assigned — KOTs will be blocked for this item.</p>
            ) : null}
          </div>
          <Button type="button" size="icon" variant="ghost" className="shrink-0" aria-label={expanded ? "Collapse" : "Expand"} onClick={() => onExpandToggle()}>
            {expanded ? <ChevronDown className="h-5 w-5" /> : <ChevronRight className="h-5 w-5" />}
          </Button>
        </div>

        {expanded ? (
          <div className="mt-4 space-y-6 border-t border-bg-modal/60 pt-4">
            {!item.isActive ? (
              <p className="text-sm text-fg-yellow">
                Item is disabled — all variants are hidden from POS regardless of their individual settings
              </p>
            ) : null}
            {showKitchenHeaderRow ? (
              <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-xs font-medium uppercase tracking-wide text-fg-muted">Kitchen routing</h3>
                  {routingSaving ? <span className="text-xs text-fg-muted">Saving…</span> : null}
                  {routingSaved ? <span className="text-xs text-fg-green">Saved</span> : null}
                </div>
                <ItemRoutingSelect
                  id={`item-routing-${item.id}`}
                  className={`h-9 w-full max-w-md rounded-md border bg-bg-page px-3 text-sm text-fg-white focus:outline-none focus:ring-2 focus:ring-accent ${
                    isMenuItemUnassigned(item) ? "border-fg-yellow" : "border-bg-modal"
                  }`}
                  value={itemRoutingSelectValue(item)}
                  branchKitchens={branchKitchens}
                  stationGroups={stationGroups}
                  kitchenMode={kitchenMode}
                  onChange={async (v) => {
                    if (!v) {
                      addToast("warning", "Pick a kitchen or station group — assignment cannot be cleared.");
                      return;
                    }
                    setRoutingSaving(true);
                    try {
                      await onItemPatch(item.id, applyRoutingValueToPatchBody(v));
                      setRoutingSaved(true);
                      window.setTimeout(() => setRoutingSaved(false), 1200);
                    } catch (err) {
                      addToast("error", getApiErrorMessage(err, "Could not update assignment."));
                    } finally {
                      setRoutingSaving(false);
                    }
                  }}
                />
                {headerKitchen && !headerKitchen.is_active ? (
                  <p className="text-xs text-fg-muted">
                    This kitchen is inactive. KOTs use the fallback kitchen until it is reactivated.
                  </p>
                ) : null}
                {isMenuItemUnassigned(item) ? (
                  <p className="text-xs text-fg-yellow">No kitchen or station group assigned — KOTs will be blocked.</p>
                ) : null}
                {headerGroup ? (
                  <p className="text-xs text-fg-muted">
                    KOTs route via <span className="text-fg-white">{headerGroup.name}</span> (
                    {formatRoutingStrategyLabel(headerGroup.routing_strategy)}).
                  </p>
                ) : null}
              </div>
            ) : null}
            <div>
              <h3 className="text-xs font-medium uppercase tracking-wide text-fg-muted">Variants</h3>
              {item.variants.length === 0 ? (
                <p className="mt-2 text-sm text-fg-yellow">No variants added — not visible in POS.</p>
              ) : null}
              {item.variants.length > 0 && !item.variants.some((v) => v.isActive) ? (
                <p className="mt-2 text-sm text-fg-yellow">No active variants — not visible in POS.</p>
              ) : null}
              <div className="mt-3 space-y-3">
                {[...item.variants].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id).map((v, idx, arr) => (
                  <div key={v.id} className="flex flex-wrap items-start gap-2 rounded border border-bg-modal/50 p-2">
                    <div className="flex flex-col gap-1 pt-1">
                      <GripVertical className="h-4 w-4 text-fg-muted" aria-hidden />
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-6 w-6"
                        disabled={idx === 0}
                        onClick={() => void moveVariant(v, -1)}
                      >
                        <ArrowUp className="h-3 w-3" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-6 w-6"
                        disabled={idx === arr.length - 1}
                        onClick={() => void moveVariant(v, 1)}
                      >
                        <ArrowDown className="h-3 w-3" />
                      </Button>
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-start">
                      <DebouncedTextRow
                        fieldKey={`${v.id}-name`}
                        initial={v.name}
                        onSave={async (name) => {
                          try {
                            await saveVariantField(v.id, { name });
                          } catch (e: unknown) {
                            addToast("error", getApiErrorMessage(e, "Could not save variant name."));
                            throw e;
                          }
                        }}
                      />
                      <DebouncedPriceRow
                        fieldKey={`${v.id}-price`}
                        initialPaise={v.price}
                        currencySymbol={currencySymbol}
                        allowZero={false}
                        onSavePaise={async (paise) => {
                          try {
                            await saveVariantField(v.id, { price: paise });
                          } catch (e: unknown) {
                            addToast("error", getApiErrorMessage(e, "Could not save variant price."));
                            throw e;
                          }
                        }}
                      />
                    </div>
                    <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:items-start sm:justify-end">
                      <ToggleSwitch
                        id={`var-${v.id}`}
                        label="Active"
                        checked={v.isActive}
                        onCheckedChange={async (on) => {
                          try {
                            await saveVariantField(v.id, { is_active: on });
                          } catch (e: unknown) {
                            addToast("error", getApiErrorMessage(e, "Could not update variant."));
                          }
                        }}
                      />
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:max-w-[14rem]">
                        <Button
                          type="button"
                          variant="ghost"
                          className="h-auto justify-start p-0 text-left text-xs text-[#d24343cf] hover:bg-transparent hover:underline"
                          onClick={() => onOpenRecipeForVariant(v)}
                        >
                          Configure recipe
                        </Button>
                        {v.hasRecipe ? (
                          <p className="text-xs text-fg-muted">
                            {variantRecipeNames[v.id] === undefined
                              ? "Loading…"
                              : variantRecipeNames[v.id]!.length > 0
                                ? variantRecipeNames[v.id]!.join(", ")
                                : "—"}
                          </p>
                        ) : (
                          <p className="text-xs text-fg-muted">No recipe — stock not deducted from sales.</p>
                        )}
                      </div>
                      <Button type="button" size="icon" variant="ghost" className="shrink-0 text-fg-red" onClick={() => void deleteVariant(v)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                ))}
                {draftVariant?.itemId === item.id ? (
                  <div className="flex flex-wrap items-center gap-2 rounded border border-dashed border-bg-modal p-2">
                    <Input
                      placeholder="Variant name"
                      value={draftVariant.name}
                      autoFocus
                      className="max-w-xs"
                      onChange={(e) => setDraftVariant((d) => (d && d.itemId === item.id ? { ...d, name: e.target.value } : d))}
                    />
                    <Input
                      placeholder="Price"
                      type="number"
                      className="w-28"
                      value={draftVariant.price}
                      onChange={(e) => setDraftVariant((d) => (d && d.itemId === item.id ? { ...d, price: e.target.value } : d))}
                    />
                    <Button type="button" size="icon" variant="secondary" onClick={() => void addVariant()}>
                      <Check className="h-4 w-4" />
                    </Button>
                    <Button type="button" size="icon" variant="ghost" onClick={() => setDraftVariant(null)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                className="mt-3 text-sm font-medium text-accent hover:underline"
                onClick={() => setDraftVariant({ itemId: item.id, name: "", price: "" })}
              >
                + Add Variant
              </button>
            </div>

            <div>
              <h3 className="text-xs font-medium uppercase tracking-wide text-fg-muted">Modifiers</h3>
              <div className="mt-3 space-y-3">
                {item.modifiers.map((m) => (
                  <div key={m.id} className="flex flex-wrap items-start gap-2 rounded border border-bg-modal/50 p-2">
                    <DebouncedTextRow
                      fieldKey={`mod-${m.id}-name`}
                      initial={m.name}
                      onSave={async (name) => {
                        try {
                          await saveModifierField(m.id, { name });
                        } catch (e: unknown) {
                          addToast("error", getApiErrorMessage(e, "Could not save modifier name."));
                          throw e;
                        }
                      }}
                    />
                    <div className="flex flex-col">
                      <DebouncedPriceRow
                        fieldKey={`mod-${m.id}-price`}
                        initialPaise={m.price}
                        currencySymbol={currencySymbol}
                        allowZero
                        onSavePaise={async (paise) => {
                          try {
                            await saveModifierField(m.id, { price: paise });
                          } catch (e: unknown) {
                            addToast("error", getApiErrorMessage(e, "Could not save modifier price."));
                            throw e;
                          }
                        }}
                      />
                      <span className="text-xs text-fg-muted">0 = free</span>
                    </div>
                    <ToggleSwitch
                      id={`mod-${m.id}`}
                      label="Active"
                      checked={m.isActive}
                      onCheckedChange={async (on) => {
                        try {
                          await saveModifierField(m.id, { is_active: on });
                        } catch (e: unknown) {
                          addToast("error", getApiErrorMessage(e, "Could not update modifier."));
                        }
                      }}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      className="text-xs text-accent"
                      onClick={() => onOpenModifierIngredientsFor(m)}
                    >
                      Edit Ingredients
                      {modifierIngredientCounts[m.id] !== undefined && modifierIngredientCounts[m.id]! > 0
                        ? ` (${modifierIngredientCounts[m.id]} mapped)`
                        : ""}
                    </Button>
                    <Button type="button" size="icon" variant="ghost" className="text-fg-red" onClick={() => void deleteModifier(m)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                {draftModifier?.itemId === item.id ? (
                  <div className="flex flex-wrap items-center gap-2 rounded border border-dashed border-bg-modal p-2">
                    <Input
                      placeholder="Modifier name"
                      value={draftModifier.name}
                      autoFocus
                      className="max-w-xs"
                      onChange={(e) => setDraftModifier((d) => (d && d.itemId === item.id ? { ...d, name: e.target.value } : d))}
                    />
                    <Input
                      placeholder="Price (0 free)"
                      type="number"
                      className="w-28"
                      value={draftModifier.price}
                      onChange={(e) => setDraftModifier((d) => (d && d.itemId === item.id ? { ...d, price: e.target.value } : d))}
                    />
                    <Button type="button" size="icon" variant="secondary" onClick={() => void addModifier()}>
                      <Check className="h-4 w-4" />
                    </Button>
                    <Button type="button" size="icon" variant="ghost" onClick={() => setDraftModifier(null)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                className="mt-3 text-sm font-medium text-accent hover:underline"
                onClick={() => setDraftModifier({ itemId: item.id, name: "", price: "0" })}
              >
                + Add Modifier
              </button>
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <ToggleSwitch
                  id={`tax-${item.id}`}
                  label="Taxable Item"
                  checked={item.isTaxable}
                  onCheckedChange={async (on) => {
                    setTaxSaving(true);
                    try {
                      await onItemPatch(item.id, { is_taxable: on });
                      setTaxSaved(true);
                      window.setTimeout(() => setTaxSaved(false), 1200);
                    } catch (e: unknown) {
                      addToast("error", getApiErrorMessage(e, "Could not update."));
                    } finally {
                      setTaxSaving(false);
                    }
                  }}
                />
                {taxSaving ? <span className="text-xs text-fg-muted">Saving…</span> : null}
                {taxSaved ? <span className="text-xs text-fg-green">Saved</span> : null}
              </div>
              <p className="text-xs text-fg-muted">GST will be applied to this item at the configured rate.</p>
              <div className="flex flex-wrap items-center gap-3">
                <ToggleSwitch
                  id={`menu-${item.id}`}
                  label="Show in Menu"
                  checked={item.showInMenu}
                  onCheckedChange={async (on) => {
                    setMenuSaving(true);
                    try {
                      await onItemPatch(item.id, { show_in_menu: on });
                      setMenuSaved(true);
                      window.setTimeout(() => setMenuSaved(false), 1200);
                    } catch (e: unknown) {
                      addToast("error", getApiErrorMessage(e, "Could not update."));
                    } finally {
                      setMenuSaving(false);
                    }
                  }}
                />
                {menuSaving ? <span className="text-xs text-fg-muted">Saving…</span> : null}
                {menuSaved ? <span className="text-xs text-fg-green">Saved</span> : null}
              </div>
              <p className="text-xs text-fg-muted">
                When off, this item is used for internal stock tracking only and is never shown to staff in the POS ordering screen.
              </p>
            </div>

            <div>
              <button
                type="button"
                className="text-sm font-medium text-fg-red hover:underline"
                onClick={() =>
                  setConfirm({
                    title: "Delete Item",
                    description:
                      "Are you sure you want to delete this item? If it has been used in any orders, it will be disabled and hidden from the POS instead of permanently deleted.",
                    destructive: true,
                    onConfirm: async () => {
                      setConfirm(null);
                      try {
                        await onItemDelete(item.id);
                      } catch (e: unknown) {
                        addToast("error", getApiErrorMessage(e, "Could not delete item."));
                      }
                    },
                  })
                }
              >
                Delete Item
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {confirm ? (
        <ConfirmationModal
          open
          title={confirm.title}
          description={confirm.description}
          destructive={confirm.destructive}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void Promise.resolve(confirm.onConfirm())}
        />
      ) : null}
    </>
  );
}
