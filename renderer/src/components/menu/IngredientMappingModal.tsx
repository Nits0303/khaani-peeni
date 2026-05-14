import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, ClipboardCopy, ClipboardPaste, Info, X } from "lucide-react";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { cn } from "@renderer/lib/utils";
import { useUIStore } from "@renderer/stores/ui-store";

export type MappingMode = "variant_recipe" | "modifier_ingredients";

interface RecipeLineApi {
  ingredient_id: number | null;
  internal_item_id: number | null;
  quantity: number;
  name: string;
  unit: string;
}

interface StockIngredientApi {
  id: number;
  name: string;
  unit: string;
  category_id?: number | null;
  category_name?: string | null;
}

interface InternalItemApi {
  id: number;
  name: string;
  unit: string;
}

type SearchRow =
  | { kind: "ingredient"; id: number; name: string; unit: string; categoryName: string | null }
  | { kind: "internal"; id: number; name: string; unit: string };

type StagedLine = SearchRow & { quantity: number; rowKey: string };

function lineKey(row: SearchRow): string {
  return row.kind === "ingredient" ? `i:${row.id}` : `m:${row.id}`;
}

function linesEqual(a: StagedLine[], b: StagedLine[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const norm = (x: StagedLine[]) =>
    [...x]
      .map((r) => ({ k: r.rowKey, q: r.quantity }))
      .sort((p, q) => p.k.localeCompare(q.k));
  const na = norm(a);
  const nb = norm(b);
  return na.every((v, i) => v.k === nb[i]?.k && v.q === nb[i]?.q);
}

export type DraftRecipeIngredientLine = {
  ingredient_id: number | null;
  internal_item_id: number | null;
  quantity: number;
  /** Set when picking in draft mode — for display only; omit on API PUT. */
  name?: string;
};

export interface IngredientMappingModalProps {
  open: boolean;
  mode: MappingMode;
  token: string | null;
  /** variant id when mode is variant_recipe (not used when draftVariantRecipe is true) */
  variantId?: number;
  /** modifier id when mode is modifier_ingredients */
  modifierId?: number;
  itemName: string;
  secondaryName: string;
  onClose: () => void;
  onSaved: (payload: { variantId?: number; hasRecipe?: boolean; modifierId?: number; count: number }) => void;
  /** When true, load picker catalog only and commit via onDraftRecipeSave (no variant id yet). */
  draftVariantRecipe?: boolean;
  /** Seed lines when opening draft recipe editor (e.g. user re-opens before save). */
  initialDraftRecipe?: DraftRecipeIngredientLine[] | null;
  onDraftRecipeSave?: (ingredients: DraftRecipeIngredientLine[]) => void;
  /** Called after load so parent can show modifier mapping count before save */
  onLoadedCounts?: (modifierId: number, count: number) => void;
  /** Other variants of the same menu item — copy recipe from one of these via API */
  siblingVariants?: { id: number; name: string }[];
}

export const IngredientMappingModal = ({
  open,
  mode,
  token,
  variantId,
  modifierId,
  itemName,
  secondaryName,
  onClose,
  onSaved,
  draftVariantRecipe = false,
  initialDraftRecipe = null,
  onDraftRecipeSave,
  onLoadedCounts,
  siblingVariants = [],
}: IngredientMappingModalProps): JSX.Element | null => {
  const addToast = useUIStore((s) => s.addToast);
  /** Parent often passes inline fns; including them in `load` deps would retrigger fetch after every onLoadedCounts. */
  const addToastRef = useRef(addToast);
  const onCloseRef = useRef(onClose);
  const onLoadedCountsRef = useRef(onLoadedCounts);
  addToastRef.current = addToast;
  onCloseRef.current = onClose;
  onLoadedCountsRef.current = onLoadedCounts;

  /** Ignore async results after Strict Mode remount or close — avoids stale onClose() wiping the modal. */
  const loadEffectGeneration = useRef(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [cloneSourceId, setCloneSourceId] = useState<string>("");
  const [templateList, setTemplateList] = useState<{ id: number; name: string }[]>([]);
  const [templatePick, setTemplatePick] = useState<string>("");
  const [stockRows, setStockRows] = useState<StockIngredientApi[]>([]);
  const [internalRows, setInternalRows] = useState<InternalItemApi[]>([]);
  const [staged, setStaged] = useState<StagedLine[]>([]);
  const [initialStaged, setInitialStaged] = useState<StagedLine[]>([]);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [qtyErrorKeys, setQtyErrorKeys] = useState<Set<string>>(new Set());

  const title =
    mode === "variant_recipe" && draftVariantRecipe
      ? "Recipe — default variant"
      : mode === "variant_recipe"
        ? "Configure Recipe"
        : "Configure Modifier Ingredients";
  const saveLabel =
    mode === "variant_recipe" && draftVariantRecipe
      ? "Apply"
      : mode === "variant_recipe"
        ? "Save Recipe"
        : "Save";
  const discardTitle = mode === "variant_recipe" ? "Discard Recipe Changes" : "Discard Changes";
  const discardDescription =
    mode === "variant_recipe"
      ? "You have unsaved changes to this recipe. Are you sure you want to discard them?"
      : "You have unsaved changes to modifier ingredients. Are you sure you want to discard them?";

  const searchPool: SearchRow[] = useMemo(() => {
    const a: SearchRow[] = stockRows.map((r) => ({
      kind: "ingredient" as const,
      id: r.id,
      name: r.name,
      unit: r.unit,
      categoryName: r.category_name ?? null,
    }));
    const b: SearchRow[] = internalRows.map((r) => ({
      kind: "internal" as const,
      id: r.id,
      name: r.name,
      unit: r.unit,
    }));
    return [...a, ...b];
  }, [internalRows, stockRows]);

  const categoryOptions = useMemo(() => {
    const names = new Set<string>();
    for (const r of stockRows) {
      names.add(r.category_name?.trim() || "Uncategorized");
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [stockRows]);

  const filteredSearch = useMemo(() => {
    let pool = searchPool;
    if (categoryFilter !== "all") {
      pool = pool.filter(
        (r) => r.kind === "internal" || (r.categoryName?.trim() || "Uncategorized") === categoryFilter
      );
    }
    const q = search.trim().toLowerCase();
    if (!q) {
      return pool;
    }
    return pool.filter((r) => r.name.toLowerCase().includes(q));
  }, [search, searchPool, categoryFilter]);

  const stagedKeys = useMemo(() => new Set(staged.map((s) => s.rowKey)), [staged]);

  const isStale = (generation: number | null): boolean =>
    generation != null && generation !== loadEffectGeneration.current;

  const load = useCallback(
    async (generation: number | null) => {
      if (!token || !open) {
        setLoading(false);
        return;
      }
      const vid = variantId;
      const mid = modifierId === undefined || modifierId === null ? NaN : Number(modifierId);

      if (mode === "variant_recipe" && draftVariantRecipe) {
        setLoading(true);
        setSearch("");
        setCategoryFilter("all");
        setTemplatePick("");
        setCloneSourceId("");
        setQtyErrorKeys(new Set());
        try {
          const data = await apiGet<{
            stock_ingredients: StockIngredientApi[];
            internal_items: InternalItemApi[];
          }>(`/api/menu/recipe-picker-catalog`, token);
          if (isStale(generation)) {
            return;
          }
          setStockRows(data.stock_ingredients);
          setInternalRows(data.internal_items);
          setTemplateList([]);
          const seedLines = initialDraftRecipe ?? [];
          const next: StagedLine[] = [];
          for (const ln of seedLines) {
            if (ln.ingredient_id != null) {
              const meta = data.stock_ingredients.find((s) => s.id === ln.ingredient_id);
              if (meta) {
                next.push({
                  kind: "ingredient",
                  id: meta.id,
                  name: meta.name,
                  unit: meta.unit,
                  categoryName: meta.category_name ?? null,
                  quantity: ln.quantity,
                  rowKey: `i:${meta.id}`,
                });
              }
            } else if (ln.internal_item_id != null) {
              const meta = data.internal_items.find((s) => s.id === ln.internal_item_id);
              if (meta) {
                next.push({
                  kind: "internal",
                  id: meta.id,
                  name: meta.name,
                  unit: meta.unit,
                  quantity: ln.quantity,
                  rowKey: `m:${meta.id}`,
                });
              }
            }
          }
          setStaged(next);
          setInitialStaged(next);
        } catch (e: unknown) {
          if (!isStale(generation)) {
            addToastRef.current("error", getApiErrorMessage(e, "Could not load."));
            onCloseRef.current();
          }
        } finally {
          if (!isStale(generation)) {
            setLoading(false);
          }
        }
        return;
      }

      if (mode === "variant_recipe" && !Number.isInteger(vid)) {
        setLoading(false);
        return;
      }
      if (mode === "modifier_ingredients" && !Number.isInteger(mid)) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setSearch("");
      setCategoryFilter("all");
      setTemplatePick("");
      setCloneSourceId("");
      setQtyErrorKeys(new Set());
      try {
        if (mode === "variant_recipe") {
        const data = await apiGet<{
          recipe: RecipeLineApi[];
          stock_ingredients: StockIngredientApi[];
          internal_items: InternalItemApi[];
        }>(`/api/menu/variants/${vid}/recipe`, token);
        if (isStale(generation)) {
          return;
        }
        setStockRows(data.stock_ingredients);
        setInternalRows(data.internal_items);
        try {
          const tpl = await apiGet<{ id: number; name: string }[]>("/api/stock/recipe-templates", token);
          if (!isStale(generation)) {
            setTemplateList(Array.isArray(tpl) ? tpl : []);
          }
        } catch {
          if (!isStale(generation)) {
            setTemplateList([]);
          }
        }
        const next: StagedLine[] = data.recipe.map((r) => {
          if (r.ingredient_id != null) {
            const meta = data.stock_ingredients.find((s) => s.id === r.ingredient_id);
            return {
              kind: "ingredient",
              id: r.ingredient_id,
              name: r.name,
              unit: r.unit,
              categoryName: meta?.category_name ?? null,
              quantity: r.quantity,
              rowKey: `i:${r.ingredient_id}`,
            };
          }
          return {
            kind: "internal",
            id: r.internal_item_id!,
            name: r.name,
            unit: r.unit,
            quantity: r.quantity,
            rowKey: `m:${r.internal_item_id}`,
          };
        });
        setStaged(next);
        setInitialStaged(next);
      } else {
        const data = await apiGet<{
          ingredients: RecipeLineApi[];
          stock_ingredients: StockIngredientApi[];
          internal_items: InternalItemApi[];
          modifier_id: number;
        }>(`/api/menu/modifiers/${mid as number}/ingredients`, token);
        if (isStale(generation)) {
          return;
        }
        setStockRows(data.stock_ingredients);
        setInternalRows(data.internal_items);
        const next: StagedLine[] = data.ingredients.map((r) => {
          if (r.ingredient_id != null) {
            const meta = data.stock_ingredients.find((s) => s.id === r.ingredient_id);
            return {
              kind: "ingredient",
              id: r.ingredient_id,
              name: r.name,
              unit: r.unit,
              categoryName: meta?.category_name ?? null,
              quantity: r.quantity,
              rowKey: `i:${r.ingredient_id}`,
            };
          }
          return {
            kind: "internal",
            id: r.internal_item_id!,
            name: r.name,
            unit: r.unit,
            quantity: r.quantity,
            rowKey: `m:${r.internal_item_id}`,
          };
        });
        setStaged(next);
        setInitialStaged(next);
        onLoadedCountsRef.current?.(data.modifier_id, data.ingredients.length);
        setTemplateList([]);
      }
    } catch (e: unknown) {
      if (isStale(generation)) {
        return;
      }
      addToastRef.current("error", getApiErrorMessage(e, "Could not load."));
      onCloseRef.current();
    } finally {
      if (!isStale(generation)) {
        setLoading(false);
      }
    }
    },
    [draftVariantRecipe, initialDraftRecipe, mode, modifierId, open, token, variantId]
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    const gen = ++loadEffectGeneration.current;
    void load(gen);
    return () => {
      loadEffectGeneration.current += 1;
    };
  }, [open, load]);

  const dirty = useMemo(() => !linesEqual(staged, initialStaged), [initialStaged, staged]);

  const copyRecipeClipboard = useCallback(async () => {
    if (!staged.length) {
      addToast("error", "Nothing to copy.");
      return;
    }
    const payload = {
      k: "kp-recipe",
      v: 1 as const,
      mode,
      lines: staged.map((r) => ({
        t: r.kind === "ingredient" ? ("i" as const) : ("m" as const),
        id: r.id,
        q: r.quantity,
      })),
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload));
      addToast("success", "Recipe copied to clipboard.");
    } catch {
      addToast("error", "Could not access clipboard.");
    }
  }, [addToast, mode, staged]);

  const pasteRecipeClipboard = useCallback(async () => {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      addToast("error", "Could not read clipboard.");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      addToast("error", "Clipboard is not a recipe JSON.");
      return;
    }
    if (!parsed || typeof parsed !== "object") {
      return;
    }
    const o = parsed as Record<string, unknown>;
    if (o.k !== "kp-recipe" || o.v !== 1 || o.mode !== mode || !Array.isArray(o.lines)) {
      addToast("error", "Clipboard does not contain a recipe for this editor.");
      return;
    }
    const next: StagedLine[] = [];
    for (const raw of o.lines) {
      if (!raw || typeof raw !== "object") {
        continue;
      }
      const ln = raw as Record<string, unknown>;
      const t = ln.t;
      const id = Number(ln.id);
      const q = Number(ln.q);
      if ((t !== "i" && t !== "m") || !Number.isInteger(id) || !Number.isFinite(q) || q < 0.01) {
        addToast("error", "Invalid clipboard line.");
        return;
      }
      if (t === "i") {
        const row = stockRows.find((s) => s.id === id);
        if (!row) {
          addToast("error", `Stock ingredient id ${id} is missing.`);
          return;
        }
        next.push({
          kind: "ingredient",
          id: row.id,
          name: row.name,
          unit: row.unit,
          categoryName: row.category_name ?? null,
          quantity: q,
          rowKey: `i:${row.id}`,
        });
      } else {
        const row = internalRows.find((s) => s.id === id);
        if (!row) {
          addToast("error", `Internal item id ${id} is missing.`);
          return;
        }
        next.push({
          kind: "internal",
          id: row.id,
          name: row.name,
          unit: row.unit,
          quantity: q,
          rowKey: `m:${row.id}`,
        });
      }
    }
    if (next.length === 0) {
      addToast("error", "No valid lines in clipboard.");
      return;
    }
    setStaged(next);
    addToast("success", "Recipe pasted from clipboard.");
  }, [addToast, internalRows, mode, stockRows]);

  const loadTemplateSelection = useCallback(async () => {
    const id = Number.parseInt(templatePick, 10);
    if (!token || !Number.isInteger(id)) {
      addToast("error", "Choose a template.");
      return;
    }
    try {
      const data = await apiGet<{
        lines: { ingredient_id: number; quantity: number; name: string; unit: string }[];
      }>(`/api/stock/recipe-templates/${id}`, token);
      const next: StagedLine[] = [];
      for (const ln of data.lines) {
        const row = stockRows.find((s) => s.id === ln.ingredient_id);
        if (!row) {
          addToast("error", `Template uses missing ingredient: ${ln.name}`);
          return;
        }
        next.push({
          kind: "ingredient",
          id: row.id,
          name: row.name,
          unit: row.unit,
          categoryName: row.category_name ?? null,
          quantity: ln.quantity,
          rowKey: `i:${row.id}`,
        });
      }
      setStaged(next);
      addToast("success", "Template loaded — review quantities and save.");
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Could not load template."));
    }
  }, [addToast, stockRows, templatePick, token]);

  const saveAsTemplate = useCallback(async () => {
    if (draftVariantRecipe) {
      return;
    }
    if (!token) {
      return;
    }
    const onlyIng = staged.filter((s) => s.kind === "ingredient");
    if (onlyIng.length === 0) {
      addToast("error", "Templates can only include stock ingredients (not internal items).");
      return;
    }
    const name = window.prompt("Name for this recipe template?");
    if (!name?.trim()) {
      return;
    }
    try {
      await apiPost(
        "/api/stock/recipe-templates",
        {
          name: name.trim(),
          lines: onlyIng.map((r) => ({ ingredient_id: r.id, quantity: r.quantity })),
        },
        token
      );
      addToast("success", "Template saved.");
      const tpl = await apiGet<{ id: number; name: string }[]>("/api/stock/recipe-templates", token);
      setTemplateList(Array.isArray(tpl) ? tpl : []);
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Could not save template."));
    }
  }, [addToast, draftVariantRecipe, staged, token]);

  const cloneFromSibling = useCallback(async () => {
    const sid = Number.parseInt(cloneSourceId, 10);
    if (!token || !variantId || !Number.isInteger(sid)) {
      addToast("error", "Select a variant to copy from.");
      return;
    }
    try {
      const data = await apiPost<{
        variant_id: number;
        has_recipe: boolean;
        recipe: unknown[];
      }>(`/api/menu/variants/${variantId}/recipe/clone-from/${sid}`, {}, token);
      addToast("success", "Recipe copied from selected variant.");
      await load(null);
      onSaved({ variantId: data.variant_id, hasRecipe: data.has_recipe, count: data.recipe.length });
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Clone failed."));
    }
  }, [addToast, cloneSourceId, load, onSaved, token, variantId]);

  const tryClose = (): void => {
    if (dirty) {
      setDiscardOpen(true);
    } else {
      onClose();
    }
  };

  const addRow = (row: SearchRow): void => {
    const k = lineKey(row);
    if (stagedKeys.has(k)) {
      return;
    }
    setStaged((prev) => [...prev, { ...row, quantity: 1, rowKey: k }]);
  };

  const removeRow = (rowKey: string): void => {
    setStaged((prev) => prev.filter((r) => r.rowKey !== rowKey));
    setQtyErrorKeys((prev) => {
      const n = new Set(prev);
      n.delete(rowKey);
      return n;
    });
  };

  const save = async (): Promise<void> => {
    if (!token) {
      return;
    }
    const bad = new Set<string>();
    for (const r of staged) {
      if (!Number.isFinite(r.quantity) || r.quantity < 0.01) {
        bad.add(r.rowKey);
      }
    }
    if (bad.size > 0) {
      setQtyErrorKeys(bad);
      addToast("error", "All ingredient quantities must be greater than zero.");
      return;
    }
    setQtyErrorKeys(new Set());
    const ingredients = staged.map((r) =>
      r.kind === "ingredient"
        ? { ingredient_id: r.id, internal_item_id: null as number | null, quantity: r.quantity }
        : { ingredient_id: null as number | null, internal_item_id: r.id, quantity: r.quantity }
    );
    try {
      if (mode === "variant_recipe" && draftVariantRecipe) {
        const withNames: DraftRecipeIngredientLine[] = staged.map((r) =>
          r.kind === "ingredient"
            ? {
                ingredient_id: r.id,
                internal_item_id: null as number | null,
                quantity: r.quantity,
                name: r.name,
              }
            : {
                ingredient_id: null as number | null,
                internal_item_id: r.id,
                quantity: r.quantity,
                name: r.name,
              }
        );
        onDraftRecipeSave?.(withNames);
        addToast("success", withNames.length > 0 ? "Recipe will be saved with the new item." : "Recipe cleared for this draft.");
        onClose();
        return;
      }
      if (mode === "variant_recipe") {
        const data = await apiPut<{ has_recipe: boolean; variant_id: number; recipe: unknown[] }>(
          `/api/menu/variants/${variantId}/recipe`,
          { ingredients },
          token
        );
        addToast("success", "Recipe saved successfully.");
        onSaved({ variantId: data.variant_id, hasRecipe: data.has_recipe, count: data.recipe.length });
        onClose();
      } else {
        const data = await apiPut<{ modifier_id: number; ingredients: unknown[] }>(
          `/api/menu/modifiers/${modifierId}/ingredients`,
          { ingredients },
          token
        );
        addToast("success", "Modifier ingredients saved.");
        onSaved({ modifierId: data.modifier_id, count: data.ingredients.length });
        onLoadedCounts?.(data.modifier_id, data.ingredients.length);
        onClose();
      }
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Save failed."));
    }
  };

  if (!open) {
    return null;
  }

  const noIngredientsAtAll = !loading && stockRows.length === 0 && internalRows.length === 0;
  const showVariantRecipeExtras = mode === "variant_recipe" && !draftVariantRecipe;

  return (
    <>
      <Dialog.Root
        open={open}
        onOpenChange={(o) => {
          if (!o) {
            onClose();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content
            className="fixed left-1/2 top-1/2 z-[80] flex h-[min(40rem,92vh)] w-full max-w-4xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-bg-modal bg-bg-modal shadow-xl focus:outline-none"
            onPointerDownOutside={(e) => e.preventDefault()}
            onInteractOutside={(e) => e.preventDefault()}
            onEscapeKeyDown={(e) => {
              e.preventDefault();
              tryClose();
            }}
          >
            <div className="shrink-0 border-b border-bg-modal p-5">
              <Dialog.Title className="text-lg font-semibold text-fg-white">{title}</Dialog.Title>
              <p className="mt-1 text-sm text-fg-muted">
                {itemName} · {secondaryName}
              </p>
            </div>

            {!loading ? (
              <div className="flex shrink-0 flex-wrap items-end gap-2 border-b border-bg-modal px-4 py-3 md:px-5">
                <div className="flex min-w-[130px] flex-col gap-1">
                  <span className="text-xs text-fg-muted">Category filter</span>
                  <select
                    className="rounded border border-bg-modal bg-bg-page px-2 py-1.5 text-sm text-fg-white"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                  >
                    <option value="all">All</option>
                    {categoryOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                {showVariantRecipeExtras && templateList.length > 0 ? (
                  <div className="flex min-w-[150px] flex-col gap-1">
                    <span className="text-xs text-fg-muted">Template</span>
                    <select
                      className="rounded border border-bg-modal bg-bg-page px-2 py-1.5 text-sm text-fg-white"
                      value={templatePick}
                      onChange={(e) => setTemplatePick(e.target.value)}
                    >
                      <option value="">Choose…</option>
                      {templateList.map((t) => (
                        <option key={t.id} value={String(t.id)}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                {showVariantRecipeExtras && templateList.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!templatePick}
                    onClick={() => void loadTemplateSelection()}
                  >
                    Load template
                  </Button>
                ) : null}
                {showVariantRecipeExtras ? (
                  <Button type="button" size="sm" variant="secondary" onClick={() => void saveAsTemplate()}>
                    Save as template
                  </Button>
                ) : null}
                <Button type="button" size="sm" variant="secondary" onClick={() => void copyRecipeClipboard()}>
                  <ClipboardCopy className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  Copy
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={() => void pasteRecipeClipboard()}>
                  <ClipboardPaste className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  Paste
                </Button>
                {showVariantRecipeExtras && siblingVariants.length > 0 ? (
                  <>
                    <div className="flex min-w-[150px] flex-col gap-1">
                      <span className="text-xs text-fg-muted">Copy from variant</span>
                      <select
                        className="rounded border border-bg-modal bg-bg-page px-2 py-1.5 text-sm text-fg-white"
                        value={cloneSourceId}
                        onChange={(e) => setCloneSourceId(e.target.value)}
                      >
                        <option value="">Select…</option>
                        {siblingVariants.map((v) => (
                          <option key={v.id} value={String(v.id)}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      className="bg-fg-blue/90 text-fg-white hover:brightness-110"
                      disabled={!cloneSourceId}
                      onClick={() => void cloneFromSibling()}
                    >
                      Clone
                    </Button>
                  </>
                ) : null}
              </div>
            ) : null}

            {loading ? (
              <div className="flex flex-1 items-center justify-center text-fg-muted">Loading…</div>
            ) : (
              <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 md:grid-cols-2">
                <div className="flex min-h-0 flex-col border-b border-bg-modal p-4 md:border-b-0 md:border-r">
                  {noIngredientsAtAll ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-2 text-center">
                      <Info className="h-10 w-10 text-fg-blue" aria-hidden />
                      <p className="text-sm text-fg-muted">
                        No ingredients available. Please add ingredients in the Stock module before configuring recipes.
                      </p>
                      <p className="text-xs text-fg-muted">Ingredients are managed from the Stock section of the sidebar.</p>
                    </div>
                  ) : (
                    <>
                      <Input
                        placeholder="Search ingredients…"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        className="mb-3 shrink-0"
                      />
                      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
                        {filteredSearch.length === 0 ? (
                          <p className="text-sm text-fg-muted">No ingredients match your search.</p>
                        ) : (
                          <ul className="space-y-1">
                            {filteredSearch.map((row) => {
                              const added = stagedKeys.has(lineKey(row));
                              return (
                                <li key={lineKey(row)}>
                                  <button
                                    type="button"
                                    disabled={added}
                                    onClick={() => addRow(row)}
                                    className={cn(
                                      "flex w-full items-center justify-between rounded-md px-2 py-2 text-left text-sm transition-colors hover:bg-bg-page/60",
                                      added && "cursor-default opacity-50"
                                    )}
                                  >
                                    <span>
                                      <span className="text-fg-white">{row.name}</span>
                                      <span className="text-fg-muted"> · {row.unit}</span>
                                      {row.kind === "internal" ? (
                                        <span className="ml-2 rounded bg-fg-blue/20 px-1.5 py-0.5 text-xs text-fg-blue">
                                          Internal Item
                                        </span>
                                      ) : null}
                                    </span>
                                    {added ? <Check className="h-4 w-4 shrink-0 text-fg-green" aria-hidden /> : null}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    </>
                  )}
                </div>

                <div className="flex min-h-0 flex-col p-4">
                  <p className="mb-2 shrink-0 text-xs font-medium uppercase tracking-wide text-fg-yellow">
                    {mode === "variant_recipe" ? "Recipe" : "Mapped ingredients"}
                  </p>
                  <div className="min-h-0 flex-1 overflow-y-auto pr-1">
                    {staged.length === 0 ? (
                      <p className="text-sm text-fg-muted">
                        {mode === "variant_recipe"
                          ? "No ingredients added yet. Search and select ingredients on the left to build the recipe."
                          : "No ingredients mapped yet. Search and select ingredients on the left."}
                      </p>
                    ) : (
                      <ul className="space-y-3">
                        {staged.map((r) => (
                          <li
                            key={r.rowKey}
                            className={cn(
                              "flex flex-wrap items-start gap-2 rounded-md border border-bg-modal/80 p-2",
                              qtyErrorKeys.has(r.rowKey) && "border-fg-red/60"
                            )}
                          >
                            <div className="min-w-0 flex-1">
                              <p className="font-medium text-fg-white">{r.name}</p>
                              <div className="mt-1 flex flex-wrap items-center gap-2">
                                <Input
                                  type="number"
                                  min={0.01}
                                  step="any"
                                  className="h-9 w-28"
                                  value={Number.isFinite(r.quantity) ? String(r.quantity) : ""}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    const v = raw === "" ? Number.NaN : Number.parseFloat(raw);
                                    setStaged((prev) =>
                                      prev.map((x) => (x.rowKey === r.rowKey ? { ...x, quantity: v } : x))
                                    );
                                  }}
                                />
                                <span className="text-sm text-fg-muted">{r.unit}</span>
                              </div>
                              {qtyErrorKeys.has(r.rowKey) ? (
                                <p className="mt-1 text-xs text-fg-red">Enter a quantity greater than zero (min 0.01).</p>
                              ) : null}
                            </div>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="shrink-0 text-fg-muted hover:text-fg-white"
                              aria-label="Remove"
                              onClick={() => removeRow(r.rowKey)}
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="flex shrink-0 justify-end gap-3 border-t border-bg-modal p-4">
              <Button type="button" variant="secondary" onClick={tryClose}>
                Cancel
              </Button>
              <Button type="button" className="bg-accent text-fg-white hover:brightness-110" onClick={() => void save()}>
                {saveLabel}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {discardOpen ? (
        <ConfirmationModal
          open
          title={discardTitle}
          description={discardDescription}
          destructive
          onCancel={() => setDiscardOpen(false)}
          onConfirm={() => {
            setDiscardOpen(false);
            onClose();
          }}
        />
      ) : null}
    </>
  );
};
