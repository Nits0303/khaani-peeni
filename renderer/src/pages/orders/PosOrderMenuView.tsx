import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, MoreVertical, Tag } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@renderer/components/ui/dropdown-menu";
import { Input } from "@renderer/components/ui/input";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { PosOrderPanel } from "@renderer/components/orders/PosOrderPanel";
import { ApiError, apiGet, apiPost } from "@renderer/lib/api";
import { formatMoney } from "@renderer/lib/format-money";
import { formatTableLabel } from "@renderer/lib/format-table-name";
import { subscribeRealtimeEvent } from "@renderer/lib/realtime";
import { cn } from "@renderer/lib/utils";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useOrdersStore, type StagedModifier } from "@renderer/stores/orders-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useToast } from "@renderer/hooks/useToast";
import { useUIStore } from "@renderer/stores/ui-store";
import type { PosCategory, PosItem } from "@renderer/pages/orders/pos-menu-types";

interface PosDataResponse {
  categories: PosCategory[];
  cache: { last_updated: string; category_count: number; item_count: number };
}

const useDebounced = <T,>(value: T, ms: number): T => {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setD(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return d;
};

export const PosOrderMenuView = ({
  onBack,
  onKotSuccess,
  canSendKot,
  canCancel,
}: {
  onBack: () => void;
  onKotSuccess: () => void;
  canSendKot: boolean;
  canCancel: boolean;
}): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const posContext = useOrdersStore((s) => s.posContext);
  const closePosAndHold = useOrdersStore((s) => s.closePosAndHold);
  const addOrMergeStagedItem = useOrdersStore((s) => s.addOrMergeStagedItem);
  const stagedForOrder = useOrdersStore((s) =>
    posContext ? s.stagedByOrderId[posContext.orderId] ?? [] : []
  );
  const setPosMenuSidebarIconsOnly = useUIStore((s) => s.setPosMenuSidebarIconsOnly);
  const { showError, showSuccess } = useToast();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const [posData, setPosData] = useState<PosDataResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [promoEligibleItems, setPromoEligibleItems] = useState<{ allItems: boolean; ids: Set<number> }>({
    allItems: false,
    ids: new Set(),
  });
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 300);
  const [expandedItemKey, setExpandedItemKey] = useState<string | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState<number | null>(null);
  const [itemQty, setItemQty] = useState(1);
  const [modifierQty, setModifierQty] = useState<Record<number, number>>({});
  const [variantError, setVariantError] = useState(false);
  const [flashKey, setFlashKey] = useState<string | null>(null);

  const tabScrollRef = useRef<HTMLDivElement>(null);
  const [tabFade, setTabFade] = useState({ left: false, right: false });
  const itemsGridRef = useRef<HTMLDivElement>(null);

  const loadPos = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const dineInTableId =
        posContext != null &&
        posContext.orderType === "DINE_IN" &&
        posContext.tableId != null &&
        Number.isFinite(posContext.tableId)
          ? posContext.tableId
          : null;
      const qs = dineInTableId != null ? `?table_id=${dineInTableId}` : "";
      const data = await apiGet<PosDataResponse>(`/api/menu/pos-data${qs}`, token);
      setPosData(data);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof ApiError ? e.message : "Could not load menu.");
    }
  }, [token, posContext?.orderType, posContext?.tableId]);

  useEffect(() => {
    void loadPos();
  }, [loadPos]);

  useEffect(() => {
    const off = subscribeRealtimeEvent("MENU_CHANGED", () => {
      void loadPos();
    });
    return off;
  }, [loadPos]);

  const orderTypeForPromo = posContext?.orderType ?? null;
  useEffect(() => {
    if (!token) return;
    let alive = true;
    interface PromoListItem {
      id: number;
      applies_to: "ALL" | "CATEGORY" | "SPECIFIC";
      eligible_item_ids: number[] | null;
    }
    const load = async (): Promise<void> => {
      try {
        const qs = orderTypeForPromo ? `?service_mode=${encodeURIComponent(orderTypeForPromo)}` : "";
        const res = await apiGet<{ promos: PromoListItem[] }>(`/api/promos/eligible${qs}`, token);
        if (!alive) return;
        let allItems = false;
        const ids = new Set<number>();
        for (const p of res.promos ?? []) {
          if (p.applies_to === "ALL" || p.eligible_item_ids == null) {
            allItems = true;
          } else {
            for (const id of p.eligible_item_ids) ids.add(id);
          }
        }
        setPromoEligibleItems({ allItems, ids });
      } catch {
        if (alive) setPromoEligibleItems({ allItems: false, ids: new Set() });
      }
    };
    void load();
    // Poll once per minute so the indicator picks up time-window transitions without
    // requiring the cashier to leave and re-enter the POS view.
    const t = window.setInterval(() => void load(), 60_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [token, orderTypeForPromo]);

  const isPromoEligible = useCallback(
    (itemId: number): boolean => promoEligibleItems.allItems || promoEligibleItems.ids.has(itemId),
    [promoEligibleItems]
  );

  useEffect(() => {
    setPosMenuSidebarIconsOnly(true);
    return () => setPosMenuSidebarIconsOnly(false);
  }, [setPosMenuSidebarIconsOnly]);

  const updateTabFade = useCallback((): void => {
    const el = tabScrollRef.current;
    if (!el) {
      return;
    }
    const { scrollLeft, scrollWidth, clientWidth } = el;
    setTabFade({
      left: scrollLeft > 2,
      right: scrollLeft + clientWidth < scrollWidth - 2,
    });
  }, []);

  useEffect(() => {
    updateTabFade();
    const el = tabScrollRef.current;
    if (!el) {
      return;
    }
    const ro = new ResizeObserver(() => updateTabFade());
    ro.observe(el);
    return () => ro.disconnect();
  }, [posData?.categories, updateTabFade]);

  const headerLabel = useMemo(() => {
    if (!posContext) {
      return "";
    }
    if (posContext.orderType === "DINE_IN") {
      return formatTableLabel(posContext.tableName);
    }
    if (posContext.orderType === "BANQUET") {
      const n = posContext.customerName?.trim();
      return n ? `Banquet — ${n}` : "Banquet";
    }
    if (posContext.orderType === "DELIVERY") {
      const n = posContext.customerName?.trim() || "Customer";
      return `Delivery — ${n}`;
    }
    const n = posContext.customerName?.trim();
    return n ? `Takeaway — ${n}` : "Takeaway";
  }, [posContext]);

  const categories = posData?.categories ?? [];
  const hasAnyVisibleItems = useMemo(() => categories.some((c) => c.items.length > 0), [categories]);
  const selectedCategory = categories.find((c) => c.id === selectedCategoryId);

  useEffect(() => {
    if (categories.length === 0) {
      return;
    }
    if (selectedCategoryId === null || !categories.some((c) => c.id === selectedCategoryId)) {
      setSelectedCategoryId(categories[0]!.id);
    }
  }, [categories, selectedCategoryId]);

  const searchLower = debouncedSearch.trim().toLowerCase();
  const searchActive = searchLower.length > 0;

  const searchResults = useMemo(() => {
    if (!searchActive || !posData) {
      return [];
    }
    const out: { categoryName: string; item: PosItem }[] = [];
    for (const c of posData.categories) {
      for (const it of c.items) {
        if (it.name.toLowerCase().includes(searchLower)) {
          out.push({ categoryName: c.name, item: it });
        }
      }
    }
    return out;
  }, [posData, searchActive, searchLower]);

  const itemExpandKey = (item: PosItem): string => `item-${item.id}`;

  const openExpand = (item: PosItem): void => {
    const key = itemExpandKey(item);
    setExpandedItemKey(key);
    setVariantError(false);
    if (item.variants.length === 1) {
      setSelectedVariantId(item.variants[0]!.id);
    } else {
      setSelectedVariantId(null);
    }
    setItemQty(1);
    const init: Record<number, number> = {};
    for (const m of item.modifiers) {
      init[m.id] = 0;
    }
    setModifierQty(init);
  };

  const collapseIfExpanded = useCallback((): void => {
    setExpandedItemKey(null);
    setSelectedVariantId(null);
    setItemQty(1);
    setModifierQty({});
    setVariantError(false);
  }, []);

  // Collapse the currently-expanded card when the user clicks anywhere outside the
  // menu grid (e.g. on the right-side order panel, the search box, or empty space).
  // The toggle button on a card already handles re-clicks via the per-card onToggle.
  useEffect(() => {
    if (expandedItemKey === null) {
      return;
    }
    const onPointerDown = (event: PointerEvent): void => {
      const grid = itemsGridRef.current;
      if (!grid) {
        return;
      }
      const target = event.target;
      if (target instanceof Node && grid.contains(target)) {
        return;
      }
      collapseIfExpanded();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [expandedItemKey, collapseIfExpanded]);

  const onAddItem = (item: PosItem): void => {
    if (!posContext || !token) {
      return;
    }
    if (item.variants.length === 0) {
      return;
    }
    if (item.variants.length > 1 && selectedVariantId === null) {
      setVariantError(true);
      return;
    }
    const vid = item.variants.length === 1 ? item.variants[0]!.id : selectedVariantId!;
    const variant = item.variants.find((v) => v.id === vid);
    if (!variant) {
      return;
    }
    const mods: StagedModifier[] = [];
    for (const m of item.modifiers) {
      const q = modifierQty[m.id] ?? 0;
      if (q > 0) {
        mods.push({
          modifier_id: m.id,
          modifier_name: m.name,
          price_snapshot: m.price,
          quantity: q,
        });
      }
    }
    addOrMergeStagedItem(posContext.orderId, {
      order_id: posContext.orderId,
      variant_id: variant.id,
      item_name: item.name,
      variant_name: variant.name,
      price_snapshot: variant.price,
      is_taxable_snapshot: item.is_taxable,
      modifiers: mods,
      quantity: Math.max(1, itemQty),
      notes: "",
    });
    const key = itemExpandKey(item);
    setFlashKey(key);
    window.setTimeout(() => setFlashKey(null), 500);
    collapseIfExpanded();
  };

  const back = (): void => {
    // Sprint 26 follow-up: a dine-in capture creates an empty PENDING order
    // shell before the staff actually adds any items. If they back out without
    // staging or sending anything, drop the shell so it doesn't pile up under
    // the table's order picker. The server only deletes orders that are still
    // empty server-side, so this is safe even if another device added items.
    const ctx = posContext;
    if (ctx && token && stagedForOrder.length === 0) {
      void apiPost(`/api/orders/${ctx.orderId}/discard-empty`, {}, token).catch(() => {
        // best-effort cleanup — silently ignore failures
      });
    }
    closePosAndHold();
    onBack();
  };

  const handleCancel = useCallback(async (): Promise<void> => {
    if (!posContext || !token || cancelling) return;
    setCancelling(true);
    try {
      await apiPost(`/api/orders/${posContext.orderId}/cancel`, {}, token);
      showSuccess("Order cancelled.");
      setCancelOpen(false);
      closePosAndHold();
      onBack();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not cancel order.");
    } finally {
      setCancelling(false);
    }
  }, [posContext, token, cancelling, showSuccess, showError, closePosAndHold, onBack]);

  if (!posContext) {
    return (
      <div className="flex flex-1 items-center justify-center text-fg-muted">
        No active order.
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-bg-modal bg-bg-page">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-bg-modal bg-bg-card px-4">
        <Button type="button" variant="ghost" size="icon" className="shrink-0 text-fg-yellow" aria-label="Back" onClick={back}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold text-fg-white">{headerLabel}</h1>
        {canCancel ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="shrink-0 text-fg-muted"
                aria-label="Order actions"
              >
                <MoreVertical className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="border-bg-modal bg-bg-card">
              <DropdownMenuItem
                className="text-fg-white focus:bg-bg-modal"
                onClick={() => setCancelOpen(true)}
              >
                Cancel Order…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </header>

      <ConfirmationModal
        open={cancelOpen}
        title="Cancel Order"
        description="This order and all its items will be cancelled. If this order has been sent to the kitchen, the kitchen will be notified of the cancellation. This action cannot be undone."
        destructive
        confirmDisabled={cancelling}
        onCancel={() => {
          if (!cancelling) setCancelOpen(false);
        }}
        onConfirm={() => void handleCancel()}
      />

      {loadError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-fg-muted">
          <p>{loadError}</p>
          <Button type="button" variant="secondary" onClick={() => void loadPos()}>
            Retry
          </Button>
        </div>
      ) : !posData ? (
        <div className="flex flex-1 items-center justify-center text-fg-muted">Loading menu…</div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-row">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {!hasAnyVisibleItems && !searchActive ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <p className="max-w-md text-fg-white">No menu items are available for this table.</p>
                <p className="max-w-md text-sm text-fg-muted">
                  In Floor-Locked kitchen mode, only items assigned to a kitchen on this table&apos;s floor appear
                  here. Assign items to that kitchen in Menu, or link a kitchen to this floor in Settings → Business
                  configuration.
                </p>
                <Button type="button" variant="secondary" onClick={() => void loadPos()}>
                  Refresh menu
                </Button>
              </div>
            ) : (
              <>
                <div className="relative h-11 shrink-0 border-b border-bg-modal">
                  {tabFade.left ? (
                    <div
                      className="pointer-events-none absolute left-0 top-0 z-[1] h-full w-8 bg-gradient-to-r from-bg-page to-transparent"
                      aria-hidden
                    />
                  ) : null}
                  {tabFade.right ? (
                    <div
                      className="pointer-events-none absolute right-0 top-0 z-[1] h-full w-8 bg-gradient-to-l from-bg-page to-transparent"
                      aria-hidden
                    />
                  ) : null}
                  <div
                    ref={tabScrollRef}
                    onScroll={updateTabFade}
                    className={cn(
                      "no-scrollbar flex h-full items-stretch gap-2 overflow-x-auto scroll-smooth px-3 py-1.5",
                      searchActive && "pointer-events-none opacity-40"
                    )}
                    aria-hidden={searchActive}
                  >
                    {categories.map((c) => {
                      const active = c.id === selectedCategoryId && !searchActive;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          className={cn(
                            "shrink-0 whitespace-nowrap rounded-md px-3 py-2 text-[13px] font-medium transition-colors",
                            active ? "bg-accent text-bg-page" : "bg-bg-card text-fg-muted hover:text-fg-white"
                          )}
                          onClick={() => {
                            setSelectedCategoryId(c.id);
                            collapseIfExpanded();
                          }}
                        >
                          {c.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="shrink-0 border-b border-bg-modal/50 p-3">
                  <Input
                    placeholder="Search menu…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="max-w-md bg-bg-card"
                  />
                </div>

                <div ref={itemsGridRef} className="min-h-0 flex-1 overflow-y-auto p-4">
                  {searchActive ? (
                    <div className="grid auto-rows-min grid-cols-3 items-start gap-3 min-[1400px]:grid-cols-4">
                      {searchResults.map(({ categoryName, item }) => {
                        const key = itemExpandKey(item);
                        const exp = expandedItemKey === key;
                        return (
                          <PosItemCard
                            key={key}
                            item={item}
                            expanded={exp}
                            flash={flashKey === key}
                            currencySymbol={currencySymbol}
                            categoryName={categoryName}
                            promoEligible={isPromoEligible(item.id)}
                            selectedVariantId={selectedVariantId}
                            itemQty={itemQty}
                            variantError={variantError}
                            modifierQty={modifierQty}
                            onToggle={() => (exp ? collapseIfExpanded() : openExpand(item))}
                            onSelectVariant={setSelectedVariantId}
                            onItemQtyDelta={(delta) => setItemQty((q) => Math.max(1, q + delta))}
                            onModDelta={(mid, delta) =>
                              setModifierQty((mq) => {
                                const cur = mq[mid] ?? 0;
                                return { ...mq, [mid]: Math.max(0, cur + delta) };
                              })
                            }
                            onAdd={() => onAddItem(item)}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <div className="grid auto-rows-min grid-cols-3 items-start gap-3 min-[1400px]:grid-cols-4">
                      {(selectedCategory?.items ?? []).map((item) => {
                        const key = itemExpandKey(item);
                        const exp = expandedItemKey === key;
                        return (
                          <PosItemCard
                            key={key}
                            item={item}
                            expanded={exp}
                            flash={flashKey === key}
                            currencySymbol={currencySymbol}
                            promoEligible={isPromoEligible(item.id)}
                            selectedVariantId={selectedVariantId}
                            itemQty={itemQty}
                            variantError={variantError}
                            modifierQty={modifierQty}
                            onToggle={() => (exp ? collapseIfExpanded() : openExpand(item))}
                            onSelectVariant={setSelectedVariantId}
                            onItemQtyDelta={(delta) => setItemQty((q) => Math.max(1, q + delta))}
                            onModDelta={(mid, delta) =>
                              setModifierQty((mq) => {
                                const cur = mq[mid] ?? 0;
                                return { ...mq, [mid]: Math.max(0, cur + delta) };
                              })
                            }
                            onAdd={() => onAddItem(item)}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          <PosOrderPanel
            posContext={posContext}
            token={token}
            categories={categories}
            currencySymbol={currencySymbol}
            canSendKot={canSendKot}
            onKotSuccess={onKotSuccess}
          />
        </div>
      )}
    </div>
  );
};

function PosItemCard({
  item,
  expanded,
  flash,
  currencySymbol,
  categoryName,
  promoEligible,
  selectedVariantId,
  itemQty,
  variantError,
  modifierQty,
  onToggle,
  onSelectVariant,
  onItemQtyDelta,
  onModDelta,
  onAdd,
}: {
  item: PosItem;
  expanded: boolean;
  flash: boolean;
  currencySymbol: string;
  categoryName?: string;
  promoEligible?: boolean;
  selectedVariantId: number | null;
  itemQty: number;
  variantError: boolean;
  modifierQty: Record<number, number>;
  onToggle: () => void;
  onSelectVariant: (id: number) => void;
  onItemQtyDelta: (delta: number) => void;
  onModDelta: (modifierId: number, delta: number) => void;
  onAdd: () => void;
}): JSX.Element {
  const priceLabel =
    item.variants.length === 0
      ? "—"
      : item.variants.length === 1
        ? formatMoney(currencySymbol, item.variants[0]!.price)
        : (() => {
            const prices = item.variants.map((v) => v.price);
            const min = Math.min(...prices);
            const max = Math.max(...prices);
            return min === max ? formatMoney(currencySymbol, min) : `${formatMoney(currencySymbol, min)} – ${formatMoney(currencySymbol, max)}`;
          })();

  return (
    <div
      className={`rounded-lg border bg-bg-card transition-colors ${
        expanded ? "border-accent ring-1 ring-accent/40" : "border-bg-modal hover:border-accent/80"
      } ${flash ? "ring-2 ring-fg-green" : ""}`}
    >
      <button type="button" className="w-full p-3 text-left" onClick={onToggle}>
        {categoryName ? <p className="mb-1 text-xs text-fg-muted">{categoryName}</p> : null}
        <div className="flex items-start justify-between gap-2">
          <span className="font-semibold text-fg-white">{item.name}</span>
          <span className="flex shrink-0 items-center gap-1.5">
            {promoEligible && !flash ? (
              <Tag className="h-4 w-4 text-fg-yellow" aria-label="Eligible for active promo" />
            ) : null}
            {flash ? <Check className="h-5 w-5 text-fg-green" aria-hidden /> : null}
          </span>
        </div>
        <p className="mt-1 text-sm text-fg-muted">{priceLabel}</p>
      </button>
      {expanded ? (
        <div className="border-t border-bg-modal px-3 pb-3 pt-2">
          <p className="mb-2 font-semibold text-fg-white">{item.name}</p>
          <div className="mb-3">
            <p className="mb-1 text-xs uppercase tracking-wide text-fg-muted">Variant</p>
            {item.variants.length === 1 ? (
              <p className="text-sm text-fg-white">
                {item.variants[0]!.name} · {formatMoney(currencySymbol, item.variants[0]!.price)}
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {item.variants.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    className={`rounded-md px-3 py-1.5 text-sm ${
                      selectedVariantId === v.id ? "bg-accent text-bg-page" : "bg-bg-modal text-fg-white"
                    }`}
                    onClick={() => onSelectVariant(v.id)}
                  >
                    {v.name} · {formatMoney(currencySymbol, v.price)}
                  </button>
                ))}
              </div>
            )}
            {variantError ? <p className="mt-1 text-sm text-fg-red">Please select a variant</p> : null}
          </div>
          {item.modifiers.length > 0 ? (
            <div className="mb-3 space-y-2">
              <p className="text-xs uppercase tracking-wide text-fg-muted">Modifiers</p>
              {item.modifiers.map((m) => {
                const q = modifierQty[m.id] ?? 0;
                const priceLabelMod = m.price === 0 ? "Free" : formatMoney(currencySymbol, m.price);
                return (
                  <div key={m.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-fg-white">
                      {m.name} <span className="text-fg-muted">({priceLabelMod})</span>
                    </span>
                    <div className="flex items-center gap-1">
                      <Button type="button" size="icon" variant="secondary" className="h-8 w-8" onClick={() => onModDelta(m.id, -1)}>
                        −
                      </Button>
                      <span className="w-6 text-center tabular-nums">{q}</span>
                      <Button type="button" size="icon" variant="secondary" className="h-8 w-8" onClick={() => onModDelta(m.id, 1)}>
                        +
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
          <div className="mb-3">
            <p className="mb-1 text-xs uppercase tracking-wide text-fg-muted">Quantity</p>
            <div className="flex items-center gap-2">
              <Button type="button" size="icon" variant="secondary" className="h-8 w-8" onClick={() => onItemQtyDelta(-1)}>
                −
              </Button>
              <span className="w-8 text-center font-semibold tabular-nums text-fg-white">{itemQty}</span>
              <Button type="button" size="icon" variant="secondary" className="h-8 w-8" onClick={() => onItemQtyDelta(1)}>
                +
              </Button>
            </div>
          </div>
          <Button type="button" className="w-full bg-accent text-bg-page hover:brightness-110" onClick={onAdd}>
            Add to Order ({itemQty})
          </Button>
        </div>
      ) : null}
    </div>
  );
}
