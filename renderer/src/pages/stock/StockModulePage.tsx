import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { GripVertical, Search } from "lucide-react";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { StarterIngredientsModal } from "@renderer/components/stock/StarterIngredientsModal";
import { Button } from "@renderer/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@renderer/components/ui/dropdown-menu";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { DatePicker } from "@renderer/components/ui/date-picker";
import { Sheet, SheetContent } from "@renderer/components/ui/sheet";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { formatStockDisplay, stockStatusForRow } from "@renderer/lib/stock-display";
import { ensureRealtimeConnected, subscribeRealtimeEvent } from "@renderer/lib/realtime";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useUIStore } from "@renderer/stores/ui-store";
import { useToast } from "@renderer/hooks/useToast";
import { cn } from "@renderer/lib/utils";
import { SuppliersTab } from "./SuppliersTab";
import { PurchaseOrdersTab } from "./PurchaseOrdersTab";

type TabKey = "live" | "ledger" | "suppliers" | "purchase_orders";

interface IngredientRow {
  id: number;
  name: string;
  unit: string;
  category_id?: number | null;
  category_name?: string | null;
  current_stock: number;
  low_stock_threshold: number;
  is_active: boolean;
  last_updated: string | null;
}

interface StockSupplierOption {
  id: number;
  name: string;
  is_active: boolean;
}

interface LedgerEntry {
  id: number;
  ingredient_id: number;
  ingredient_name: string;
  ingredient_unit?: string;
  entry_type: string;
  quantity_change: number;
  stock_before: number;
  stock_after: number;
  reference_type: string | null;
  reference_id: number | null;
  notes: string | null;
  created_at: string;
  performed_by_name: string;
}

const WASTAGE_REASONS: { value: string; label: string }[] = [
  { value: "DROPPED", label: "Dropped — Ingredient physically dropped or spilled" },
  { value: "EXPIRED", label: "Expired — Item past its usable date" },
  { value: "BURNT", label: "Burnt — Overcooked or burnt during preparation" },
  { value: "CUSTOMER_RETURN", label: "Customer return — Item returned by customer and cannot be reused" },
  { value: "OTHER", label: "Other — describe below" },
];

const UNITS = ["grams", "ml", "pcs", "kg", "litre"] as const;

function useDebounced<T>(value: T, ms: number): T {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setD(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return d;
}

/**
 * SQLite `datetime('now')` returns `YYYY-MM-DD HH:MM:SS` (UTC) without an explicit
 * timezone marker. JS `Date` parses such strings as local time, which makes ledger
 * rows look like they happened hours in the past for any non-UTC outlet (e.g. IST
 * sees a freshly-recorded inward as "5 hours ago"). Normalise to ISO-with-Z so the
 * timestamp is always read as UTC before formatting.
 */
function parseLedgerTimestamp(raw: string): Date {
  if (!raw) {
    return new Date(NaN);
  }
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)) {
    return new Date(raw);
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(raw)) {
    return new Date(`${raw.replace(" ", "T")}Z`);
  }
  return new Date(raw);
}

function formatRelativeLedgerTime(iso: string): string {
  const d = parseLedgerTimestamp(iso);
  const t = d.getTime();
  if (Number.isNaN(t)) {
    return iso;
  }
  const diff = Date.now() - t;
  const sec = Math.floor(diff / 1000);
  if (sec < 45) {
    return "Just now";
  }
  const min = Math.floor(sec / 60);
  if (min < 60) {
    return `${min} min ago`;
  }
  const hr = Math.floor(min / 60);
  if (hr < 24) {
    return `${hr} hour${hr === 1 ? "" : "s"} ago`;
  }
  const days = Math.floor(hr / 24);
  if (days === 1) {
    return `Yesterday at ${new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false }).format(d)}`;
  }
  return new Intl.DateTimeFormat(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function referenceLabel(refType: string | null, refId: number | null): string {
  if (refType === "ORDER" && refId != null) {
    return `Order #${refId}`;
  }
  if (refType === "WASTAGE_LOG") {
    return "Wastage entry";
  }
  return "Manual adjustment";
}

function DebouncedThresholdInput({
  ingredientId,
  initial,
  baseUnit,
  disabled,
  onSave,
}: {
  ingredientId: number;
  initial: number;
  /** Ingredient base unit from API (e.g. grams) — used to show the correct suffix beside the value. */
  baseUnit: string;
  disabled?: boolean;
  onSave: (n: number) => Promise<void>;
}): JSX.Element {
  const [value, setValue] = useState(String(initial));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const lastSaved = useRef(initial);
  const blurTimer = useRef<number | null>(null);

  useEffect(() => {
    setValue(String(initial));
    lastSaved.current = initial;
  }, [initial, ingredientId]);

  const flush = useCallback(async () => {
    const n = Number.parseFloat(value);
    if (!Number.isFinite(n) || n < 0) {
      setValue(String(lastSaved.current));
      return;
    }
    if (Math.abs(n - lastSaved.current) < 1e-9) {
      return;
    }
    setSaving(true);
    try {
      await onSave(n);
      lastSaved.current = n;
      setValue(String(n));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1200);
    } catch {
      setValue(String(lastSaved.current));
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

  const thresholdNum = Number.parseFloat(value);
  const dispTh = formatStockDisplay(baseUnit, Number.isFinite(thresholdNum) ? thresholdNum : 0);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-1.5">
        <Input
          type="number"
          min={0}
          step="any"
          value={value}
          disabled={disabled}
          draggable={false}
          onChange={(e) => setValue(e.target.value)}
          onBlur={onBlur}
          onFocus={onFocus}
          className="h-8 w-24 bg-bg-page"
        />
        <span className="shrink-0 text-sm text-fg-muted">{dispTh.unitLabel}</span>
      </div>
      {saving ? <span className="text-xs text-fg-muted">Saving…</span> : null}
      {saved ? <span className="text-xs text-fg-green">Saved</span> : null}
    </div>
  );
}

export const StockModulePage = (): JSX.Element => {
  const navigate = useNavigate();
  const openIngredientUsageModal = useUIStore((s) => s.openIngredientUsageModal);
  const token = useAuthStore((s) => s.token);
  const permissions = useAuthStore((s) => s.permissions);
  const accessStock = permissions.includes("ACCESS_STOCK");
  const canLogWaste = permissions.includes("CAN_LOG_WASTAGE");
  const canAddStock = permissions.includes("CAN_ADD_STOCK");
  const canEditThreshold = accessStock || canAddStock;

  const { showError, showSuccess } = useToast();

  const [tab, setTab] = useState<TabKey>(() => (accessStock ? "live" : "ledger"));
  const [searchLive, setSearchLive] = useState("");
  const debouncedLiveSearch = useDebounced(searchLive.trim().toLowerCase(), 300);
  const [showInactive, setShowInactive] = useState(false);
  const [ingredients, setIngredients] = useState<IngredientRow[]>([]);
  const [loadingList, setLoadingList] = useState(true);

  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<IngredientRow | null>(null);
  const [inwardTarget, setInwardTarget] = useState<IngredientRow | null>(null);
  const [historyTarget, setHistoryTarget] = useState<IngredientRow | null>(null);
  const [deleteIngredientTarget, setDeleteIngredientTarget] = useState<IngredientRow | null>(null);

  const [newName, setNewName] = useState("");
  const [newUnit, setNewUnit] = useState<string>("grams");
  const [newInitial, setNewInitial] = useState("0");
  const [newLow, setNewLow] = useState("0");
  const [newCategoryId, setNewCategoryId] = useState("");

  const [editName, setEditName] = useState("");
  const [editUnit, setEditUnit] = useState("");
  const [editActive, setEditActive] = useState(true);
  const [editCategoryId, setEditCategoryId] = useState("");

  const [ingredientCategories, setIngredientCategories] = useState<
    { id: number; name: string; sort_order: number; supplier_id?: number | null; supplier_name?: string | null }[]
  >([]);
  const [supplierOptions, setSupplierOptions] = useState<StockSupplierOption[]>([]);
  const [starterOpen, setStarterOpen] = useState(false);

  const [categoryDialog, setCategoryDialog] = useState<
    | { mode: "add" }
    | { mode: "rename"; id: number; currentName: string }
    | null
  >(null);
  const [categoryDialogName, setCategoryDialogName] = useState("");
  const [categoryDialogSort, setCategoryDialogSort] = useState("");
  const [categoryDialogSupplierId, setCategoryDialogSupplierId] = useState("");
  const [categoryDialogBusy, setCategoryDialogBusy] = useState(false);

  const [draggingIngredientId, setDraggingIngredientId] = useState<number | null>(null);
  const [dropHighlightSectionKey, setDropHighlightSectionKey] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const liveStockScrollRef = useRef<HTMLDivElement>(null);
  const lastDragClientYRef = useRef(0);
  const dragScrollRafRef = useRef<number | null>(null);
  const isDraggingIngredientRef = useRef(false);

  const [inwardQty, setInwardQty] = useState("");
  const [inwardNotes, setInwardNotes] = useState("");

  const [historyEntries, setHistoryEntries] = useState<LedgerEntry[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotalPages, setHistoryTotalPages] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [wSearch, setWSearch] = useState("");
  const [wIngredient, setWIngredient] = useState<IngredientRow | null>(null);
  const [wQty, setWQty] = useState("");
  const [wReason, setWReason] = useState("");
  const [wOtherDetail, setWOtherDetail] = useState("");

  const [ledgerIngredientId, setLedgerIngredientId] = useState<string>("all");
  const [ledgerTypes, setLedgerTypes] = useState<Set<string>>(
    () => new Set(["INWARD", "DEDUCTION", "WASTAGE", "ADJUSTMENT"])
  );
  const [ledgerPreset, setLedgerPreset] = useState<"today" | "last7" | "month" | "custom">("today");
  const [ledgerFrom, setLedgerFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [ledgerTo, setLedgerTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [ledgerRows, setLedgerRows] = useState<LedgerEntry[]>([]);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerTotalPages, setLedgerTotalPages] = useState(1);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerRefreshKey, setLedgerRefreshKey] = useState(0);

  const fetchIngredients = useCallback(async (): Promise<void> => {
    if (!token || (!accessStock && !canLogWaste)) {
      return;
    }
    setLoadingList(true);
    try {
      const q = new URLSearchParams();
      q.set("active_only", showInactive ? "false" : "true");
      const res = await apiGet<IngredientRow[]>(`/api/stock/ingredients?${q}`, token);
      setIngredients(Array.isArray(res) ? res : []);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load ingredients.");
      setIngredients([]);
    } finally {
      setLoadingList(false);
    }
  }, [token, accessStock, canLogWaste, showInactive, showError]);

  useEffect(() => {
    void fetchIngredients();
  }, [fetchIngredients]);

  const fetchIngredientCategories = useCallback(async (): Promise<void> => {
    if (!token || !accessStock) {
      return;
    }
    try {
      const rows = await apiGet<{ id: number; name: string; sort_order: number }[]>(
        "/api/stock/ingredient-categories",
        token
      );
      setIngredientCategories(
        Array.isArray(rows)
          ? rows.map((r) => ({
              id: r.id,
              name: r.name,
              sort_order: r.sort_order ?? 0,
              supplier_id: (r as { supplier_id?: number | null }).supplier_id ?? null,
              supplier_name: (r as { supplier_name?: string | null }).supplier_name ?? null,
            }))
          : []
      );
    } catch {
      setIngredientCategories([]);
    }
  }, [token, accessStock]);

  useEffect(() => {
    void fetchIngredientCategories();
  }, [fetchIngredientCategories]);

  const fetchSupplierOptions = useCallback(async (): Promise<void> => {
    if (!token || !canAddStock) {
      return;
    }
    try {
      const res = await apiGet<{ suppliers: StockSupplierOption[] }>("/api/stock/suppliers?active_only=true", token);
      setSupplierOptions(res.suppliers ?? []);
    } catch {
      setSupplierOptions([]);
    }
  }, [token, canAddStock]);

  useEffect(() => {
    void fetchSupplierOptions();
  }, [fetchSupplierOptions]);

  /** While dragging an ingredient, auto-scroll the category list (and page) when the pointer sits near top/bottom edges. */
  useEffect(() => {
    if (draggingIngredientId === null) {
      if (dragScrollRafRef.current != null) {
        cancelAnimationFrame(dragScrollRafRef.current);
        dragScrollRafRef.current = null;
      }
      return;
    }

    const EDGE_PX = 72;
    const SPEED_PX = 11;

    const onDragOverDoc = (e: DragEvent) => {
      lastDragClientYRef.current = e.clientY;
    };
    document.addEventListener("dragover", onDragOverDoc);

    const tick = (): void => {
      if (!isDraggingIngredientRef.current) {
        dragScrollRafRef.current = null;
        return;
      }
      const el = liveStockScrollRef.current;
      const y = lastDragClientYRef.current;
      if (el != null && y > 0) {
        const r = el.getBoundingClientRect();
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);

        if (y < r.top + EDGE_PX) {
          if (el.scrollTop > 0.5) {
            el.scrollTop = Math.max(0, el.scrollTop - SPEED_PX);
          } else {
            window.scrollBy(0, -SPEED_PX);
          }
        } else if (y > r.bottom - EDGE_PX) {
          if (el.scrollTop < maxScroll - 0.5) {
            el.scrollTop = Math.min(maxScroll, el.scrollTop + SPEED_PX);
          } else {
            window.scrollBy(0, SPEED_PX);
          }
        }
      }

      dragScrollRafRef.current = requestAnimationFrame(tick);
    };

    dragScrollRafRef.current = requestAnimationFrame(tick);

    return () => {
      document.removeEventListener("dragover", onDragOverDoc);
      if (dragScrollRafRef.current != null) {
        cancelAnimationFrame(dragScrollRafRef.current);
        dragScrollRafRef.current = null;
      }
    };
  }, [draggingIngredientId]);

  useEffect(() => {
    ensureRealtimeConnected();
    const offD = subscribeRealtimeEvent("STOCK_DEDUCTED", (data: unknown) => {
      const o = data as { ingredient_id?: number; new_current_stock?: number };
      if (o.ingredient_id == null || o.new_current_stock == null) {
        return;
      }
      setIngredients((prev) =>
        prev.map((r) => (r.id === o.ingredient_id ? { ...r, current_stock: o.new_current_stock! } : r))
      );
    });
    const offL = subscribeRealtimeEvent("LOW_STOCK_ALERT", (data: unknown) => {
      const o = data as { ingredient_id?: number; current_stock?: number; currentStock?: number };
      if (o.ingredient_id == null) {
        return;
      }
      const v = o.current_stock ?? o.currentStock;
      if (v == null) {
        return;
      }
      setIngredients((prev) => prev.map((r) => (r.id === o.ingredient_id ? { ...r, current_stock: v } : r)));
    });
    const offW = subscribeRealtimeEvent("WASTAGE_LOGGED", (data: unknown) => {
      const o = data as { ingredient_id?: number; new_current_stock?: number };
      if (o.ingredient_id == null || o.new_current_stock == null) {
        return;
      }
      setIngredients((prev) =>
        prev.map((r) => (r.id === o.ingredient_id ? { ...r, current_stock: o.new_current_stock! } : r))
      );
    });
    return () => {
      offD();
      offL();
      offW();
    };
  }, []);

  /** Ingredients matching search + inactive filter (not yet grouped). */
  const searchFilteredLive = useMemo(() => {
    let list = ingredients;
    list = showInactive ? list.filter((r) => !r.is_active) : list.filter((r) => r.is_active);
    if (debouncedLiveSearch) {
      list = list.filter((r) => r.name.toLowerCase().includes(debouncedLiveSearch));
    }
    return list;
  }, [ingredients, showInactive, debouncedLiveSearch]);

  type LiveCategorySection = {
    categoryId: number | null;
    label: string;
    rows: IngredientRow[];
  };

  /** Group by category; rows alphabetically by name; sections ordered by category sort_order, then Uncategorized, then orphans. */
  const groupedLiveSections = useMemo((): LiveCategorySection[] => {
    const byCat = new Map<number | null, IngredientRow[]>();
    for (const r of searchFilteredLive) {
      const cid = r.category_id != null && r.category_id !== undefined ? r.category_id : null;
      const arr = byCat.get(cid) ?? [];
      arr.push(r);
      byCat.set(cid, arr);
    }
    for (const arr of byCat.values()) {
      arr.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    }

    const sections: LiveCategorySection[] = [];
    const covered = new Set<number | null>();

    const sortedMeta = [...ingredientCategories].sort((a, b) => a.sort_order - b.sort_order);
    for (const c of sortedMeta) {
      const rows = byCat.get(c.id);
      if (rows && rows.length > 0) {
        sections.push({ categoryId: c.id, label: c.name, rows });
        covered.add(c.id);
      }
    }

    const uncat = byCat.get(null);
    if (uncat && uncat.length > 0) {
      sections.push({ categoryId: null, label: "Uncategorized", rows: uncat });
      covered.add(null);
    }

    const orphanKeys = [...byCat.keys()].filter((k) => !covered.has(k));
    orphanKeys.sort((a, b) => {
      const na = byCat.get(a)?.[0]?.category_name ?? "";
      const nb = byCat.get(b)?.[0]?.category_name ?? "";
      return na.localeCompare(nb, undefined, { sensitivity: "base" });
    });
    for (const key of orphanKeys) {
      const rows = byCat.get(key);
      if (!rows?.length) {
        continue;
      }
      const label = rows[0]?.category_name?.trim() || `Category ${key}`;
      sections.push({ categoryId: key, label, rows });
    }

    return sections;
  }, [searchFilteredLive, ingredientCategories]);

  const openEditIngredient = (row: IngredientRow): void => {
    setEditTarget(row);
    setEditName(row.name);
    setEditUnit(row.unit);
    setEditActive(row.is_active);
    setEditCategoryId(row.category_id != null ? String(row.category_id) : "");
  };

  const openAddForCategory = (categoryId: number | null): void => {
    setNewCategoryId(categoryId != null ? String(categoryId) : "");
    setNewName("");
    setNewUnit("grams");
    setNewInitial("0");
    setNewLow("0");
    setAddOpen(true);
  };

  const openGlobalAddIngredient = (): void => {
    setNewCategoryId("");
    setAddOpen(true);
  };

  const setIngredientActiveFlag = async (row: IngredientRow, is_active: boolean): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPut(`/api/stock/ingredients/${row.id}`, { is_active }, token);
      setIngredients((prev) => prev.map((r) => (r.id === row.id ? { ...r, is_active } : r)));
      showSuccess(is_active ? "Ingredient activated." : "Ingredient marked inactive.");
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update ingredient.");
    }
  };

  const confirmDeleteIngredient = async (): Promise<void> => {
    const row = deleteIngredientTarget;
    setDeleteIngredientTarget(null);
    if (!row || !token) {
      return;
    }
    try {
      await apiDelete<{ deleted: boolean }>(`/api/stock/ingredients/${row.id}`, token);
      setIngredients((prev) => prev.filter((r) => r.id !== row.id));
      if (editTarget?.id === row.id) {
        setEditTarget(null);
      }
      if (inwardTarget?.id === row.id) {
        setInwardTarget(null);
      }
      if (historyTarget?.id === row.id) {
        setHistoryTarget(null);
      }
      if (wIngredient?.id === row.id) {
        setWIngredient(null);
      }
      showSuccess("Ingredient deleted.");
    } catch (e) {
      if (e instanceof ApiError && e.code === "INGREDIENT_IN_USE") {
        showError(e.message, {
          action: {
            label: "Where used?",
            onClick: (dismiss) => {
              dismiss();
              openIngredientUsageModal({ ingredientId: row.id, ingredientName: row.name });
              if (permissions.includes("ACCESS_MENU")) {
                navigate("/menu");
              }
            },
          },
        });
        return;
      }
      showError(getApiErrorMessage(e, "Could not delete ingredient."));
    }
  };

  const openAddCategoryDialog = (): void => {
    const maxSo = ingredientCategories.reduce((m, c) => Math.max(m, c.sort_order), 0);
    setCategoryDialog({ mode: "add" });
    setCategoryDialogName("");
    setCategoryDialogSort(String(maxSo + 10));
    setCategoryDialogSupplierId("");
  };

  const openRenameCategoryDialog = (id: number, currentName: string): void => {
    const current = ingredientCategories.find((c) => c.id === id);
    setCategoryDialog({ mode: "rename", id, currentName });
    setCategoryDialogName(currentName);
    setCategoryDialogSort("");
    setCategoryDialogSupplierId(current?.supplier_id != null ? String(current.supplier_id) : "");
  };

  const closeCategoryDialog = (): void => {
    setCategoryDialog(null);
    setCategoryDialogName("");
    setCategoryDialogSort("");
    setCategoryDialogSupplierId("");
    setCategoryDialogBusy(false);
  };

  const sectionDropKey = (s: LiveCategorySection): string =>
    s.categoryId === null ? "uncategorized" : `cat-${s.categoryId}`;

  const isSectionCollapsed = (key: string): boolean => collapsedSections[key] === true;

  const toggleSectionCollapsed = (key: string): void => {
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const moveIngredientToCategory = useCallback(
    async (ingredientId: number, targetCategoryId: number | null, targetLabel: string): Promise<void> => {
      if (!token || !canAddStock) {
        return;
      }
      const row = ingredients.find((r) => r.id === ingredientId);
      if (!row) {
        return;
      }
      const current = row.category_id ?? null;
      if (current === targetCategoryId) {
        return;
      }
      try {
        await apiPut(
          `/api/stock/ingredients/${ingredientId}`,
          { category_id: targetCategoryId },
          token
        );
        setIngredients((prev) =>
          prev.map((r) =>
            r.id === ingredientId
              ? {
                  ...r,
                  category_id: targetCategoryId,
                  category_name: targetCategoryId != null ? targetLabel : null,
                }
              : r
          )
        );
        showSuccess(`Moved to ${targetLabel}.`);
      } catch (e) {
        showError(e instanceof ApiError ? e.message : "Could not move ingredient.");
      }
    },
    [token, canAddStock, ingredients, showError, showSuccess]
  );

  const submitCategoryDialog = async (): Promise<void> => {
    if (!token || !categoryDialog) {
      return;
    }
    const name = categoryDialogName.trim();
    if (!name) {
      showError("Category name is required.");
      return;
    }
    setCategoryDialogBusy(true);
    try {
      if (categoryDialog.mode === "add") {
        const so = Number.parseInt(categoryDialogSort, 10);
        await apiPost(
          "/api/stock/ingredient-categories",
          {
            name,
            sort_order: Number.isFinite(so) ? so : 0,
            supplier_id: categoryDialogSupplierId ? Number.parseInt(categoryDialogSupplierId, 10) : null,
          },
          token
        );
        showSuccess("Category created. Use Add in this category or edit an ingredient to assign it.");
        await fetchIngredientCategories();
      } else {
        await apiPatch(
          `/api/stock/ingredient-categories/${categoryDialog.id}`,
          {
            name,
            supplier_id: categoryDialogSupplierId ? Number.parseInt(categoryDialogSupplierId, 10) : null,
          },
          token
        );
        setIngredients((prev) =>
          prev.map((r) => (r.category_id === categoryDialog.id ? { ...r, category_name: name } : r))
        );
        await fetchIngredientCategories();
        showSuccess("Category name updated.");
      }
      closeCategoryDialog();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not save category.");
    } finally {
      setCategoryDialogBusy(false);
    }
  };

  const wastageDropdown = useMemo(() => {
    const q = wSearch.trim().toLowerCase();
    if (q.length < 2) {
      return [];
    }
    return ingredients.filter((r) => r.is_active && r.name.toLowerCase().includes(q)).slice(0, 12);
  }, [ingredients, wSearch]);

  const saveThreshold = async (id: number, low: number): Promise<void> => {
    if (!token) {
      return;
    }
    await apiPut(`/api/stock/ingredients/${id}`, { low_stock_threshold: low }, token);
    setIngredients((prev) => prev.map((r) => (r.id === id ? { ...r, low_stock_threshold: low } : r)));
  };

  const openHistory = async (row: IngredientRow, page = 1): Promise<void> => {
    if (!token) {
      return;
    }
    setHistoryTarget(row);
    setHistoryPage(page);
    setHistoryLoading(true);
    try {
      const res = await apiGet<{
        entries: LedgerEntry[];
        total_pages: number;
      }>(`/api/stock/ingredients/${row.id}/ledger?page=${page}`, token);
      setHistoryEntries(res.entries ?? []);
      setHistoryTotalPages(Math.max(1, res.total_pages ?? 1));
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load history.");
      setHistoryEntries([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const applyLedgerPreset = (p: typeof ledgerPreset): void => {
    const today = new Date();
    const ymd = (d: Date) => d.toISOString().slice(0, 10);
    if (p === "today") {
      const t = ymd(today);
      setLedgerFrom(t);
      setLedgerTo(t);
    } else if (p === "last7") {
      const start = new Date(today);
      start.setUTCDate(start.getUTCDate() - 6);
      setLedgerFrom(ymd(start));
      setLedgerTo(ymd(today));
    } else if (p === "month") {
      const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
      setLedgerFrom(ymd(start));
      setLedgerTo(ymd(today));
    }
    setLedgerPreset(p);
    setLedgerPage(1);
    setLedgerRefreshKey((k) => k + 1);
  };

  const ledgerTypeKey = useMemo(() => [...ledgerTypes].sort().join(","), [ledgerTypes]);

  const fetchFullLedger = useCallback(async (): Promise<void> => {
    if (!token || !accessStock) {
      return;
    }
    setLedgerLoading(true);
    try {
      const q = new URLSearchParams();
      q.set("page", String(ledgerPage));
      q.set("limit", "25");
      q.set("date_from", ledgerFrom);
      q.set("date_to", ledgerTo);
      if (ledgerIngredientId !== "all") {
        q.set("ingredient_id", ledgerIngredientId);
      }
      const types = ledgerTypeKey ? ledgerTypeKey.split(",") : [];
      if (types.length > 0 && types.length < 4) {
        q.set("entry_type", types.join(","));
      }
      const res = await apiGet<{
        entries: LedgerEntry[];
        total_pages: number;
      }>(`/api/stock/ledger?${q}`, token);
      setLedgerRows(res.entries ?? []);
      setLedgerTotalPages(Math.max(1, res.total_pages ?? 1));
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load ledger.");
      setLedgerRows([]);
    } finally {
      setLedgerLoading(false);
    }
  }, [token, accessStock, ledgerPage, ledgerFrom, ledgerTo, ledgerIngredientId, ledgerTypeKey, showError]);

  useEffect(() => {
    if (tab === "ledger" && accessStock) {
      void fetchFullLedger();
    }
  }, [tab, accessStock, fetchFullLedger, ledgerRefreshKey]);

  const onCreateIngredient = async (): Promise<void> => {
    if (!token || !newName.trim()) {
      return;
    }
    try {
      const res = await apiPost<{
        ingredient: IngredientRow;
      }>(
        "/api/stock/ingredients",
        {
          name: newName.trim(),
          unit: newUnit,
          initial_stock: Number.parseFloat(newInitial) || 0,
          low_stock_threshold: Number.parseFloat(newLow) || 0,
          ...(newCategoryId ? { category_id: Number.parseInt(newCategoryId, 10) } : {}),
        },
        token
      );
      setAddOpen(false);
      setNewName("");
      setNewUnit("grams");
      setNewInitial("0");
      setNewLow("0");
      setNewCategoryId("");
      if (res.ingredient) {
        setIngredients((prev) => [...prev, res.ingredient].sort((a, b) => a.name.localeCompare(b.name)));
      } else {
        void fetchIngredients();
      }
      showSuccess("Ingredient added successfully.");
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not create ingredient.");
    }
  };

  const onEditSave = async (): Promise<void> => {
    if (!token || !editTarget) {
      return;
    }
    try {
      await apiPut(
        `/api/stock/ingredients/${editTarget.id}`,
        {
          name: editName.trim(),
          unit: editUnit,
          is_active: editActive,
          category_id: editCategoryId ? Number.parseInt(editCategoryId, 10) : null,
        },
        token
      );
      setEditTarget(null);
      void fetchIngredients();
      showSuccess("Ingredient updated.");
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update ingredient.");
    }
  };

  const onInwardSubmit = async (): Promise<void> => {
    if (!token || !inwardTarget) {
      return;
    }
    const q = Number.parseFloat(inwardQty);
    if (!Number.isFinite(q) || q <= 0) {
      showError("Enter a valid quantity.");
      return;
    }
    try {
      const res = await apiPost<{
        ingredient: IngredientRow;
        production_deductions?: { name: string; quantity: number; unit: string }[];
      }>(
        `/api/stock/ingredients/${inwardTarget.id}/inward`,
        { quantity: q, notes: inwardNotes.trim() || undefined },
        token
      );
      const ing = res.ingredient;
      if (ing) {
        setIngredients((prev) => prev.map((r) => (r.id === ing.id ? { ...r, ...ing } : r)));
      }
      const ded = res.production_deductions ?? [];
      if (ded.length > 0) {
        const parts = ded.map((d) => {
          const disp = formatStockDisplay(d.unit, d.quantity);
          return `${d.name}: -${disp.valueLabel}${disp.unitLabel}`;
        });
        showSuccess(`Stock added. Raw ingredients deducted for production: ${parts.join(", ")}.`);
      } else {
        const disp = formatStockDisplay(ing?.unit ?? inwardTarget.unit, ing?.current_stock ?? 0);
        showSuccess(`Stock added successfully. New stock: ${disp.valueLabel} ${disp.unitLabel}.`);
      }
      setInwardTarget(null);
      setInwardQty("");
      setInwardNotes("");
      void fetchIngredients();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not add stock.");
    }
  };

  const onWastageSubmit = async (): Promise<void> => {
    if (!token || !wIngredient || !wReason) {
      return;
    }
    if (wReason === "OTHER" && !wOtherDetail.trim()) {
      showError("Please describe the reason for wastage.");
      return;
    }
    const q = Number.parseFloat(wQty);
    if (!Number.isFinite(q) || q <= 0) {
      showError("Enter a valid quantity.");
      return;
    }
    try {
      await apiPost(
        "/api/stock/wastage",
        {
          ingredient_id: wIngredient.id,
          quantity: q,
          reason: wReason,
          ...(wReason === "OTHER" ? { reason_detail: wOtherDetail.trim().slice(0, 200) } : {}),
        },
        token
      );
      showSuccess("Wastage logged successfully.");
      setWIngredient(null);
      setWSearch("");
      setWQty("");
      setWReason("");
      setWOtherDetail("");
      void fetchIngredients();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not log wastage.");
    }
  };

  const nameUniqueOk = !newName.trim()
    ? true
    : !ingredients.some((i) => i.name.trim().toLowerCase() === newName.trim().toLowerCase());

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {/* Page title removed — it's already shown in the global TopBar (`Stock`). Only the tab switcher is kept. */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <div className="flex gap-2 border-b border-bg-modal pb-1">
          {accessStock ? (
            <button
              type="button"
              className={cn(
                "rounded px-3 py-1.5 text-sm font-medium",
                tab === "live" ? "bg-accent text-bg-page" : "text-fg-muted hover:text-fg-white"
              )}
              onClick={() => setTab("live")}
            >
              Live Stock
            </button>
          ) : null}
          <button
            type="button"
            className={cn(
              "rounded px-3 py-1.5 text-sm font-medium",
              tab === "ledger" ? "bg-accent text-bg-page" : "text-fg-muted hover:text-fg-white"
            )}
            onClick={() => setTab("ledger")}
          >
            Stock Ledger
          </button>
          {canAddStock ? (
            <>
              <button
                type="button"
                className={cn(
                  "rounded px-3 py-1.5 text-sm font-medium",
                  tab === "suppliers" ? "bg-accent text-bg-page" : "text-fg-muted hover:text-fg-white"
                )}
                onClick={() => setTab("suppliers")}
              >
                Suppliers
              </button>
              <button
                type="button"
                className={cn(
                  "rounded px-3 py-1.5 text-sm font-medium",
                  tab === "purchase_orders" ? "bg-accent text-bg-page" : "text-fg-muted hover:text-fg-white"
                )}
                onClick={() => setTab("purchase_orders")}
              >
                Purchase Orders
              </button>
            </>
          ) : null}
        </div>
      </div>

      {tab === "suppliers" && canAddStock ? (
        <SuppliersTab canManage={canAddStock} />
      ) : null}

      {tab === "purchase_orders" && canAddStock ? (
        <PurchaseOrdersTab canManage={canAddStock} />
      ) : null}

      {tab === "live" && accessStock ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted" />
              <Input
                placeholder="Search all ingredients (every category)…"
                value={searchLive}
                onChange={(e) => setSearchLive(e.target.value)}
                className="bg-bg-card pl-9"
                aria-label="Search ingredients across all categories"
              />
            </div>
            <Button
              type="button"
              variant={showInactive ? "default" : "secondary"}
              size="sm"
              onClick={() => setShowInactive((v) => !v)}
            >
              Show Inactive
            </Button>
            {canAddStock ? (
              <div className="ml-auto flex flex-wrap gap-2">
                <Button type="button" variant="secondary" onClick={openAddCategoryDialog}>
                  Add category
                </Button>
                <Button type="button" variant="secondary" onClick={() => setStarterOpen(true)}>
                  Starter ingredients
                </Button>
                <Button type="button" className="bg-accent text-bg-page hover:brightness-110" onClick={openGlobalAddIngredient}>
                  Add Ingredient
                </Button>
              </div>
            ) : null}
          </div>
          {canAddStock ? (
            <p className="text-xs text-fg-muted">
              Drag the grip beside a row onto another category to move it. Hold near the top or bottom of the list (or window) to
              auto-scroll. Rows reorder alphabetically in the destination category.
            </p>
          ) : null}

          <div ref={liveStockScrollRef} className="min-h-0 flex-1 space-y-6 overflow-auto pr-1">
            {loadingList ? (
              <p className="p-4 text-fg-muted">Loading…</p>
            ) : groupedLiveSections.length === 0 ? (
              <div className="rounded-xl border border-bg-modal bg-bg-card p-8 text-center text-sm text-fg-muted">
                {ingredients.length === 0 ? (
                  <div className="space-y-3">
                    <p>No ingredients yet. Use Starter ingredients or Add Ingredient.</p>
                    {canAddStock ? (
                      <Button type="button" variant="secondary" size="sm" onClick={openAddCategoryDialog}>
                        Add category
                      </Button>
                    ) : null}
                  </div>
                ) : debouncedLiveSearch ? (
                  <p>No ingredients match your search across any category. Try another term or clear the search.</p>
                ) : showInactive ? (
                  <p>No inactive ingredients found.</p>
                ) : ingredients.every((r) => !r.is_active) ? (
                  <p>All ingredients are inactive. Turn on &quot;Show Inactive&quot; to see them.</p>
                ) : (
                  <p>No ingredients to display.</p>
                )}
              </div>
            ) : (
              groupedLiveSections.map((section) => {
                const sKey = sectionDropKey(section);
                const isDropTarget = dropHighlightSectionKey === sKey;
                const collapsed = isSectionCollapsed(sKey);
                return (
                <section
                  key={sKey}
                  className={cn(
                    "overflow-hidden rounded-xl border border-bg-modal bg-bg-card transition-shadow",
                    canAddStock && isDropTarget && "ring-2 ring-accent shadow-lg"
                  )}
                  onDragOver={
                    canAddStock
                      ? (e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          setDropHighlightSectionKey(sKey);
                        }
                      : undefined
                  }
                  onDragLeave={
                    canAddStock
                      ? (e) => {
                          const next = e.relatedTarget as Node | null;
                          if (next && (e.currentTarget as HTMLElement).contains(next)) {
                            return;
                          }
                          setDropHighlightSectionKey(null);
                        }
                      : undefined
                  }
                  onDrop={
                    canAddStock
                      ? (e) => {
                          e.preventDefault();
                          setDropHighlightSectionKey(null);
                          setDraggingIngredientId(null);
                          const raw = e.dataTransfer.getData("text/plain");
                          const id = Number.parseInt(raw, 10);
                          if (!Number.isInteger(id)) {
                            return;
                          }
                          void moveIngredientToCategory(id, section.categoryId, section.label);
                        }
                      : undefined
                  }
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bg-modal bg-bg-page/40 px-4 py-3">
                    <h2 className="text-base font-semibold text-fg-yellow">{section.label}</h2>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-fg-muted hover:text-fg-white"
                        onClick={() => toggleSectionCollapsed(sKey)}
                      >
                        {collapsed ? "Expand" : "Collapse"}
                      </Button>
                      {canAddStock ? (
                        <div className="flex flex-wrap items-center gap-2">
                        {section.categoryId != null ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="text-fg-muted hover:text-fg-white"
                            onClick={() => openRenameCategoryDialog(section.categoryId!, section.label)}
                          >
                            Rename category
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="shrink-0"
                          onClick={() => openAddForCategory(section.categoryId)}
                        >
                          Add in {section.label}
                        </Button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                  {!collapsed ? (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[820px] text-left text-sm">
                      <thead className="border-b border-bg-modal text-xs uppercase text-fg-muted">
                        <tr>
                          {canAddStock ? (
                            <th className="w-10 px-1 py-2" aria-label="Drag to move to another category" />
                          ) : null}
                          <th className="px-3 py-2">Ingredient</th>
                          <th className="px-3 py-2">Current Stock</th>
                          <th className="px-3 py-2">Low threshold</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Last updated</th>
                          <th className="px-3 py-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {section.rows.map((row) => {
                          const st = stockStatusForRow(row.current_stock, row.low_stock_threshold);
                          const disp = formatStockDisplay(row.unit, row.current_stock);
                          const dispTh = formatStockDisplay(row.unit, row.low_stock_threshold);
                          return (
                            <tr
                              key={row.id}
                              draggable={canAddStock}
                              onDragStart={
                                canAddStock
                                  ? (e) => {
                                      e.dataTransfer.setData("text/plain", String(row.id));
                                      e.dataTransfer.effectAllowed = "move";
                                      lastDragClientYRef.current = e.clientY;
                                      isDraggingIngredientRef.current = true;
                                      setDraggingIngredientId(row.id);
                                    }
                                  : undefined
                              }
                              onDragEnd={
                                canAddStock
                                  ? () => {
                                      isDraggingIngredientRef.current = false;
                                      if (dragScrollRafRef.current != null) {
                                        cancelAnimationFrame(dragScrollRafRef.current);
                                        dragScrollRafRef.current = null;
                                      }
                                      setDraggingIngredientId(null);
                                      setDropHighlightSectionKey(null);
                                    }
                                  : undefined
                              }
                              className={cn(
                                "border-b border-bg-modal/40",
                                canAddStock && "cursor-grab active:cursor-grabbing",
                                draggingIngredientId === row.id && "opacity-50"
                              )}
                            >
                              {canAddStock ? (
                                <td
                                  className="w-10 px-1 py-2 text-fg-muted"
                                  title="Drag into another category above or below"
                                >
                                  <GripVertical className="mx-auto h-4 w-4 shrink-0" aria-hidden />
                                </td>
                              ) : null}
                              <td className={cn("px-3 py-2 font-medium", row.is_active ? "text-fg-white" : "text-fg-muted")}>
                                {row.name}
                                {!row.is_active ? <span className="ml-2 text-xs">(Inactive)</span> : null}
                              </td>
                              <td
                                className={cn(
                                  "px-3 py-2 font-medium",
                                  st === "OK" && "text-fg-white",
                                  st === "LOW" && "text-fg-yellow",
                                  st === "CRITICAL" && "text-fg-red"
                                )}
                              >
                                <span>{disp.valueLabel}</span>
                                <span className="ml-1 text-fg-muted">{disp.unitLabel}</span>
                              </td>
                              <td className="px-3 py-2">
                                {canEditThreshold ? (
                                  <DebouncedThresholdInput
                                    ingredientId={row.id}
                                    initial={row.low_stock_threshold}
                                    baseUnit={row.unit}
                                    onSave={(n) => saveThreshold(row.id, n)}
                                  />
                                ) : (
                                  <span className="text-fg-muted">
                                    {dispTh.valueLabel} <span className="text-fg-muted/90">{dispTh.unitLabel}</span>
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2">
                                <span
                                  className={cn(
                                    "rounded px-2 py-0.5 text-xs font-semibold",
                                    st === "OK" && "bg-fg-green/20 text-fg-green",
                                    st === "LOW" && "bg-fg-yellow/20 text-fg-yellow",
                                    st === "CRITICAL" && "bg-fg-red/20 text-fg-red"
                                  )}
                                >
                                  {st}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-xs text-fg-muted">
                                {row.last_updated ? formatRelativeLedgerTime(row.last_updated) : "Never"}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button type="button" size="sm" variant="secondary" className="min-w-[4.5rem]" draggable={false}>
                                      Edit
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end" className="min-w-[11rem]">
                                    <DropdownMenuItem onSelect={() => void openHistory(row, 1)}>View history</DropdownMenuItem>
                                    {canAddStock ? (
                                      <>
                                        <DropdownMenuItem onSelect={() => setInwardTarget(row)}>Add stock</DropdownMenuItem>
                                        <DropdownMenuItem onSelect={() => openEditIngredient(row)}>Edit details</DropdownMenuItem>
                                        {row.is_active ? (
                                          <DropdownMenuItem
                                            className="text-fg-yellow focus:text-fg-yellow"
                                            onSelect={() => void setIngredientActiveFlag(row, false)}
                                          >
                                            Mark inactive
                                          </DropdownMenuItem>
                                        ) : (
                                          <DropdownMenuItem onSelect={() => void setIngredientActiveFlag(row, true)}>
                                            Mark active
                                          </DropdownMenuItem>
                                        )}
                                        <DropdownMenuItem
                                          className="text-fg-red focus:text-fg-red"
                                          onSelect={() => setDeleteIngredientTarget(row)}
                                        >
                                          Delete ingredient…
                                        </DropdownMenuItem>
                                      </>
                                    ) : null}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  ) : (
                    <div className="px-4 py-3 text-xs text-fg-muted">
                      Table hidden. Click <span className="font-medium text-fg-white">Expand</span> to view ingredients.
                    </div>
                  )}
                </section>
                );
              })
            )}
          </div>
        </div>
      ) : null}

      {tab === "ledger" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-8">
          <section className="shrink-0">
            <h2 className="mb-3 text-lg font-semibold text-fg-yellow">Log Wastage</h2>
            <div className="max-w-xl space-y-3 rounded-xl border border-bg-modal bg-bg-card p-4">
              {!wIngredient ? (
                <div>
                  <Label>Ingredient</Label>
                  <Input
                    placeholder="Search ingredient to log wastage…"
                    value={wSearch}
                    onChange={(e) => setWSearch(e.target.value)}
                    className="mt-1 bg-bg-page"
                  />
                  {wastageDropdown.length > 0 ? (
                    <ul className="mt-2 max-h-48 overflow-auto rounded border border-bg-modal bg-bg-page">
                      {wastageDropdown.map((i) => {
                        const d = formatStockDisplay(i.unit, i.current_stock);
                        return (
                          <li key={i.id}>
                            <button
                              type="button"
                              className="w-full px-3 py-2 text-left text-sm hover:bg-bg-modal"
                              onClick={() => {
                                setWIngredient(i);
                                setWSearch("");
                              }}
                            >
                              <span className="text-fg-white">{i.name}</span>
                              <span className="mt-0.5 block text-xs text-fg-muted">
                                Current: {d.valueLabel} {d.unitLabel}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-bg-modal px-3 py-1 text-sm text-fg-white">
                    {wIngredient.name}
                    <button
                      type="button"
                      className="ml-2 text-fg-muted hover:text-fg-white"
                      aria-label="Clear"
                      onClick={() => setWIngredient(null)}
                    >
                      ×
                    </button>
                  </span>
                  <p className="w-full text-xs text-fg-muted">
                    Current stock: {formatStockDisplay(wIngredient.unit, wIngredient.current_stock).valueLabel}{" "}
                    {formatStockDisplay(wIngredient.unit, wIngredient.current_stock).unitLabel}
                  </p>
                </div>
              )}
              <div>
                <Label>Quantity wasted ({wIngredient?.unit ?? "—"})</Label>
                <Input
                  type="number"
                  min={0}
                  step="any"
                  value={wQty}
                  onChange={(e) => setWQty(e.target.value)}
                  className="mt-1 bg-bg-page"
                />
              </div>
              <div>
                <Label>Reason</Label>
                <select
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white"
                  value={wReason}
                  onChange={(e) => {
                    setWReason(e.target.value);
                    if (e.target.value !== "OTHER") {
                      setWOtherDetail("");
                    }
                  }}
                >
                  <option value="">Select reason…</option>
                  {WASTAGE_REASONS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
              {wReason === "OTHER" ? (
                <div>
                  <Label>Describe the reason</Label>
                  <Input
                    value={wOtherDetail}
                    maxLength={200}
                    onChange={(e) => setWOtherDetail(e.target.value)}
                    placeholder="Up to 200 characters"
                    className="mt-1 bg-bg-page"
                  />
                </div>
              ) : null}
              <Button
                type="button"
                className="bg-fg-red text-white hover:brightness-110"
                disabled={
                  !wIngredient ||
                  !wReason ||
                  !Number.parseFloat(wQty) ||
                  Number.parseFloat(wQty) <= 0 ||
                  (wReason === "OTHER" && !wOtherDetail.trim())
                }
                onClick={() => void onWastageSubmit()}
              >
                Submit Wastage
              </Button>
            </div>
          </section>

          {accessStock ? (
            <section className="flex min-h-0 flex-1 flex-col">
              <h2 className="mb-3 shrink-0 text-lg font-semibold text-fg-yellow">Stock History</h2>
              <div className="mb-3 flex shrink-0 flex-wrap gap-3">
                <select
                  className="rounded-md border border-bg-modal bg-bg-card px-2 py-1.5 text-sm"
                  value={ledgerIngredientId}
                  onChange={(e) => {
                    setLedgerIngredientId(e.target.value);
                    setLedgerPage(1);
                    setLedgerRefreshKey((k) => k + 1);
                  }}
                >
                  <option value="all">All ingredients</option>
                  {ingredients.map((i) => (
                    <option key={i.id} value={String(i.id)}>
                      {i.name}
                    </option>
                  ))}
                </select>
                <div className="flex flex-wrap gap-2 text-xs">
                  {(["INWARD", "DEDUCTION", "WASTAGE", "ADJUSTMENT"] as const).map((t) => (
                    <label key={t} className="flex items-center gap-1 text-fg-muted">
                      <input
                        type="checkbox"
                        checked={ledgerTypes.has(t)}
                        onChange={() => {
                          setLedgerTypes((prev) => {
                            const n = new Set(prev);
                            if (n.has(t)) {
                              n.delete(t);
                            } else {
                              n.add(t);
                            }
                            return n;
                          });
                          setLedgerPage(1);
                          setLedgerRefreshKey((k) => k + 1);
                        }}
                        className="accent-accent"
                      />
                      {t}
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  {(["today", "last7", "month", "custom"] as const).map((p) => (
                    <Button
                      key={p}
                      type="button"
                      size="sm"
                      variant={ledgerPreset === p ? "default" : "secondary"}
                      className={ledgerPreset === p ? "bg-accent text-bg-page" : ""}
                      onClick={() => {
                        applyLedgerPreset(p);
                      }}
                    >
                      {p === "today" ? "Today" : p === "last7" ? "Last 7 Days" : p === "month" ? "This Month" : "Custom"}
                    </Button>
                  ))}
                </div>
                {ledgerPreset === "custom" ? (
                  <div className="flex items-center gap-2">
                    <DatePicker
                      value={ledgerFrom}
                      max={ledgerTo || undefined}
                      onChange={setLedgerFrom}
                      width={170}
                      placeholder="From"
                    />
                    <span className="text-fg-muted">to</span>
                    <DatePicker
                      value={ledgerTo}
                      min={ledgerFrom || undefined}
                      onChange={setLedgerTo}
                      width={170}
                      placeholder="To"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setLedgerPage(1);
                        setLedgerRefreshKey((k) => k + 1);
                      }}
                    >
                      Apply
                    </Button>
                  </div>
                ) : null}
              </div>
              <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-bg-modal bg-bg-card">
                <div className="max-h-[min(32rem,calc(100vh-14rem))] overflow-y-auto overflow-x-auto">
                {ledgerLoading ? (
                  <p className="p-4 text-fg-muted">Loading…</p>
                ) : (
                  <table className="w-full min-w-[900px] text-left text-sm">
                    <thead className="sticky top-0 z-10 border-b border-bg-modal bg-bg-card text-xs uppercase text-fg-muted shadow-[0_1px_0_0_var(--bg-modal)]">
                      <tr>
                        <th className="px-2 py-2">Time</th>
                        <th className="px-2 py-2">Ingredient</th>
                        <th className="px-2 py-2">Type</th>
                        <th className="px-2 py-2">Qty</th>
                        <th className="px-2 py-2">Before → After</th>
                        <th className="px-2 py-2">Reference</th>
                        <th className="px-2 py-2">By</th>
                        <th className="px-2 py-2">Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledgerRows.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-3 py-6 text-center text-fg-muted">
                            No entries.
                          </td>
                        </tr>
                      ) : (
                        ledgerRows.map((r) => {
                          const pos = r.quantity_change > 0;
                          const d = formatStockDisplay(
                            r.ingredient_unit ?? ingredients.find((i) => i.id === r.ingredient_id)?.unit ?? "grams",
                            Math.abs(r.quantity_change)
                          );
                          return (
                            <tr key={r.id} className="border-b border-bg-modal/40">
                              <td className="px-2 py-2 text-fg-muted">{formatRelativeLedgerTime(r.created_at)}</td>
                              <td className="px-2 py-2">{r.ingredient_name}</td>
                              <td className="px-2 py-2">
                                <span
                                  className={cn(
                                    "rounded px-1.5 py-0.5 text-xs font-medium",
                                    r.entry_type === "INWARD" && "bg-fg-green/20 text-fg-green",
                                    r.entry_type === "DEDUCTION" && "bg-fg-red/20 text-fg-red",
                                    r.entry_type === "WASTAGE" && "bg-fg-yellow/20 text-fg-yellow",
                                    r.entry_type === "ADJUSTMENT" && "bg-blue-500/20 text-blue-300"
                                  )}
                                >
                                  {r.entry_type}
                                </span>
                              </td>
                              <td className={cn("px-2 py-2 font-medium", pos ? "text-fg-green" : "text-fg-red")}>
                                {pos ? "+" : "−"}
                                {d.valueLabel} {d.unitLabel}
                              </td>
                              <td className="px-2 py-2 text-xs text-fg-muted">
                                {r.stock_before} → {r.stock_after}
                              </td>
                              <td className="px-2 py-2 text-xs">{referenceLabel(r.reference_type, r.reference_id)}</td>
                              <td className="px-2 py-2 text-xs">{r.performed_by_name}</td>
                              <td className="max-w-[180px] truncate px-2 py-2 text-xs text-fg-muted">{r.notes ?? "—"}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                )}
                </div>
              </div>
              {ledgerTotalPages > 1 ? (
                <div className="mt-2 flex shrink-0 justify-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={ledgerPage <= 1}
                    onClick={() => setLedgerPage((p) => p - 1)}
                  >
                    Prev
                  </Button>
                  <span className="text-sm text-fg-muted">
                    Page {ledgerPage} / {ledgerTotalPages}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={ledgerPage >= ledgerTotalPages}
                    onClick={() => setLedgerPage((p) => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}

      <Dialog.Root
        open={categoryDialog != null}
        onOpenChange={(o) => {
          if (!o) {
            closeCategoryDialog();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-fg-white">
              {categoryDialog?.mode === "add" ? "Add category" : "Rename category"}
            </Dialog.Title>
            <p className="mt-2 text-sm text-fg-muted">
              {categoryDialog?.mode === "add"
                ? "Use this name when adding ingredients or assign them in Edit details. Sections appear once a category has at least one ingredient."
                : "This updates the label for this category everywhere in stock and recipe pickers."}
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <Label>Category name</Label>
                <Input
                  value={categoryDialogName}
                  onChange={(e) => setCategoryDialogName(e.target.value)}
                  className="mt-1 bg-bg-page"
                />
              </div>
              {categoryDialog?.mode === "add" ? (
                <div>
                  <Label>Display order</Label>
                  <Input
                    type="number"
                    value={categoryDialogSort}
                    onChange={(e) => setCategoryDialogSort(e.target.value)}
                    className="mt-1 bg-bg-page"
                  />
                  <p className="mt-1 text-xs text-fg-muted">Lower numbers appear earlier in the Live Stock list.</p>
                </div>
              ) : null}
              <div>
                <Label>Supplier (optional)</Label>
                <select
                  value={categoryDialogSupplierId}
                  onChange={(e) => setCategoryDialogSupplierId(e.target.value)}
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white"
                >
                  <option value="">No default supplier</option>
                  {supplierOptions.map((supplier) => (
                    <option key={supplier.id} value={supplier.id}>
                      {supplier.name}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-fg-muted">
                  This links the category to a supplier from the Suppliers tab for cleaner stock setup.
                </p>
              </div>
            </div>
            <div className="mt-6 flex gap-2">
              <Button
                type="button"
                variant="secondary"
                className="flex-1"
                disabled={categoryDialogBusy}
                onClick={closeCategoryDialog}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="flex-1 bg-accent text-bg-page"
                disabled={categoryDialogBusy || !categoryDialogName.trim()}
                onClick={() => void submitCategoryDialog()}
              >
                {categoryDialogBusy ? "Saving…" : categoryDialog?.mode === "add" ? "Create" : "Save"}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={addOpen} onOpenChange={setAddOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Add New Ingredient</Dialog.Title>
            <div className="mt-4 space-y-3">
              <div>
                <Label>Name</Label>
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} className="mt-1 bg-bg-page" />
                {newName.trim() ? (
                  <p className={cn("mt-1 text-xs", nameUniqueOk ? "text-fg-green" : "text-fg-red")}>
                    {nameUniqueOk ? "Name available" : "Name already exists"}
                  </p>
                ) : null}
              </div>
              <div>
                <Label>Unit</Label>
                <select
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm"
                  value={newUnit}
                  onChange={(e) => setNewUnit(e.target.value)}
                >
                  {UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-fg-muted">
                  Choose the base unit. The system will automatically display in larger units (kg, litres) when quantities are
                  large.
                </p>
              </div>
              <div>
                <Label>Category (optional)</Label>
                <select
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm"
                  value={newCategoryId}
                  onChange={(e) => setNewCategoryId(e.target.value)}
                >
                  <option value="">None</option>
                  {ingredientCategories.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label>Initial stock</Label>
                <Input value={newInitial} onChange={(e) => setNewInitial(e.target.value)} className="mt-1 bg-bg-page" />
              </div>
              <div>
                <Label>Low stock threshold</Label>
                <Input value={newLow} onChange={(e) => setNewLow(e.target.value)} className="mt-1 bg-bg-page" />
              </div>
            </div>
            <div className="mt-6 flex gap-2">
              <Dialog.Close asChild>
                <Button type="button" variant="secondary" className="flex-1">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button
                type="button"
                className="flex-1 bg-accent text-bg-page"
                disabled={!newName.trim() || !nameUniqueOk}
                onClick={() => void onCreateIngredient()}
              >
                Create
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={editTarget != null} onOpenChange={(o) => !o && setEditTarget(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Edit Ingredient</Dialog.Title>
            <div className="mt-4 space-y-3">
              <div>
                <Label>Name</Label>
                <Input value={editName} onChange={(e) => setEditName(e.target.value)} className="mt-1 bg-bg-page" />
              </div>
              <div>
                <Label>Unit</Label>
                <select
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm"
                  value={editUnit}
                  onChange={(e) => setEditUnit(e.target.value)}
                >
                  {UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-fg-yellow">
                  Changing the unit does not convert existing stock quantities. All existing ledger entries and recipes use the
                  original unit.
                </p>
              </div>
              <div>
                <Label>Category</Label>
                <select
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm"
                  value={editCategoryId}
                  onChange={(e) => setEditCategoryId(e.target.value)}
                >
                  <option value="">None</option>
                  {ingredientCategories.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <label className="flex items-center gap-2 text-sm text-fg-muted">
                <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} className="accent-accent" />
                Active
              </label>
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setEditTarget(null)}>
                Cancel
              </Button>
              <Button type="button" className="flex-1 bg-accent text-bg-page" onClick={() => void onEditSave()}>
                Save
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={inwardTarget != null} onOpenChange={(o) => !o && setInwardTarget(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-fg-white">
              Add Stock — {inwardTarget?.name ?? ""}
            </Dialog.Title>
            {inwardTarget ? (
              <p className="mt-2 text-sm text-fg-muted">
                Current stock: {formatStockDisplay(inwardTarget.unit, inwardTarget.current_stock).valueLabel}{" "}
                {formatStockDisplay(inwardTarget.unit, inwardTarget.current_stock).unitLabel}
              </p>
            ) : null}
            <div className="mt-4 space-y-3">
              <div>
                <Label>Quantity to add ({inwardTarget?.unit ?? ""})</Label>
                <Input value={inwardQty} onChange={(e) => setInwardQty(e.target.value)} className="mt-1 bg-bg-page" />
              </div>
              <div>
                <Label>Notes</Label>
                <Input
                  placeholder="e.g. New delivery from supplier, weekly restock."
                  value={inwardNotes}
                  onChange={(e) => setInwardNotes(e.target.value)}
                  className="mt-1 bg-bg-page"
                />
              </div>
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setInwardTarget(null)}>
                Cancel
              </Button>
              <Button type="button" className="flex-1 bg-accent text-bg-page" onClick={() => void onInwardSubmit()}>
                Add Stock
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {deleteIngredientTarget ? (
        <ConfirmationModal
          open
          title="Delete ingredient"
          description={`Permanently remove “${deleteIngredientTarget.name}”? This is only allowed when the ingredient is not used in any recipe or modifier, not in a recipe template, and has no stock or wastage history. Otherwise the server will refuse and you can mark it inactive instead.`}
          destructive
          onCancel={() => setDeleteIngredientTarget(null)}
          onConfirm={() => void confirmDeleteIngredient()}
        />
      ) : null}

      <Sheet open={historyTarget != null} onOpenChange={(o) => !o && setHistoryTarget(null)}>
        <SheetContent className="w-full max-w-md overflow-y-auto border-l border-bg-modal bg-bg-page p-4">
          <h2 className="text-lg font-semibold text-accent">Stock History — {historyTarget?.name}</h2>
          {historyLoading ? (
            <p className="mt-4 text-fg-muted">Loading…</p>
          ) : historyEntries.length === 0 ? (
            <p className="mt-4 text-fg-muted">No ledger entries yet.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {historyEntries.map((r) => {
                const unit = historyTarget?.unit ?? "grams";
                const ch = formatStockDisplay(unit, Math.abs(r.quantity_change));
                const pos = r.quantity_change > 0;
                return (
                  <li key={r.id} className="rounded border border-bg-modal p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={cn(
                          "rounded px-2 py-0.5 text-xs font-medium",
                          r.entry_type === "INWARD" && "bg-fg-green/20 text-fg-green",
                          r.entry_type === "DEDUCTION" && "bg-fg-red/20 text-fg-red",
                          r.entry_type === "WASTAGE" && "bg-fg-yellow/20 text-fg-yellow",
                          r.entry_type === "ADJUSTMENT" && "bg-blue-500/20 text-blue-300"
                        )}
                      >
                        {r.entry_type}
                      </span>
                      <span className="text-xs text-fg-muted">{formatRelativeLedgerTime(r.created_at)}</span>
                    </div>
                    <p className={cn("mt-2 font-semibold", pos ? "text-fg-green" : "text-fg-red")}>
                      {pos ? "+" : "−"}
                      {ch.valueLabel} {ch.unitLabel}
                    </p>
                    <p className="text-xs text-fg-muted">
                      {r.stock_before} → {r.stock_after}
                    </p>
                    <p className="text-xs text-fg-muted">{referenceLabel(r.reference_type, r.reference_id)}</p>
                    <p className="text-xs text-fg-muted">{r.performed_by_name}</p>
                    {r.notes ? <p className="mt-1 text-xs text-fg-white">{r.notes}</p> : null}
                  </li>
                );
              })}
            </ul>
          )}
          {historyTotalPages > 1 ? (
            <div className="mt-4 flex justify-between gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={historyPage <= 1}
                onClick={() => historyTarget && void openHistory(historyTarget, historyPage - 1)}
              >
                Previous
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={historyPage >= historyTotalPages}
                onClick={() => historyTarget && void openHistory(historyTarget, historyPage + 1)}
              >
                Next
              </Button>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      <StarterIngredientsModal
        open={starterOpen}
        token={token}
        onClose={() => setStarterOpen(false)}
        onApplied={() => void fetchIngredients()}
      />
    </div>
  );
};
