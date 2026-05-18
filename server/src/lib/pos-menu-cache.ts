import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { categories, items, modifiers, variants } from "../db/schema/menu";
import { kitchenConfig, kitchens } from "../db/schema/kitchens";
import { restaurantTables } from "../db/schema/tables";
import { resolveKotTargetKitchenId } from "./kitchen-routing";

export interface PosVariant {
  id: number;
  name: string;
  price: number;
  has_recipe: boolean;
}

export interface PosModifier {
  id: number;
  name: string;
  price: number;
}

export interface PosItem {
  id: number;
  name: string;
  is_taxable: boolean;
  show_in_menu: boolean;
  kitchen_id: number | null;
  /** Sprint 29 — set when item routes via a station group (POS floor filter always shows these). */
  station_group_id: number | null;
  variants: PosVariant[];
  modifiers: PosModifier[];
}

export interface PosCategory {
  id: number;
  name: string;
  sort_order: number;
  items: PosItem[];
}

export interface PosDataPayload {
  categories: PosCategory[];
  cache: {
    last_updated: string;
    category_count: number;
    item_count: number;
  };
}

const cachedPayloadByBranch = new Map<string, PosDataPayload>();

const buildPosDataFromDb = (branchId: string): PosDataPayload => {
  const db = getDb();
  const catRows = db
    .select()
    .from(categories)
    .where(and(eq(categories.isActive, 1), eq(categories.branchId, branchId)))
    .orderBy(asc(categories.sortOrder), asc(categories.id))
    .all();

  let itemCount = 0;
  const outCategories: PosCategory[] = [];

  for (const c of catRows) {
    const itemRows = db
      .select()
      .from(items)
      .where(
        and(
          eq(items.categoryId, c.id),
          eq(items.isActive, 1),
          eq(items.showInMenu, 1),
          eq(items.branchId, branchId)
        )
      )
      .orderBy(asc(items.sortOrder), asc(items.id))
      .all();

    const posItems: PosItem[] = [];

    for (const it of itemRows) {
      const variantRows = db
        .select()
        .from(variants)
        .where(and(eq(variants.itemId, it.id), eq(variants.isActive, 1), eq(variants.branchId, branchId)))
        .orderBy(asc(variants.sortOrder), asc(variants.id))
        .all();

      if (variantRows.length === 0) {
        continue;
      }

      const modRows = db
        .select()
        .from(modifiers)
        .where(and(eq(modifiers.itemId, it.id), eq(modifiers.isActive, 1), eq(modifiers.branchId, branchId)))
        .orderBy(asc(modifiers.id))
        .all();

      posItems.push({
        id: it.id,
        name: it.name,
        is_taxable: Boolean(it.isTaxable),
        show_in_menu: Boolean(it.showInMenu),
        kitchen_id: it.kitchenId ?? null,
        station_group_id: it.stationGroupId ?? null,
        variants: variantRows.map((v) => ({
          id: v.id,
          name: v.name,
          price: v.price,
          has_recipe: Boolean(v.hasRecipe),
        })),
        modifiers: modRows.map((m) => ({
          id: m.id,
          name: m.name,
          price: m.price,
        })),
      });
      itemCount += 1;
    }

    outCategories.push({
      id: c.id,
      name: c.name,
      sort_order: c.sortOrder,
      items: posItems,
    });
  }

  const now = new Date().toISOString();
  return {
    categories: outCategories,
    cache: {
      last_updated: now,
      category_count: outCategories.length,
      item_count: itemCount,
    },
  };
};

/**
 * FLOOR routing mode: show items on `tableFloorId`, or any item assigned to a station group.
 */
const filterPosDataByFloorLockedFloor = (base: PosDataPayload, branchId: string, tableFloorId: number): PosDataPayload => {
  const db = getDb();
  const cfg = db.select().from(kitchenConfig).where(eq(kitchenConfig.branchId, branchId)).get();
  if (!cfg || cfg.routingMode !== "FLOOR") {
    return base;
  }

  const allK = db.select().from(kitchens).where(eq(kitchens.branchId, branchId)).all();
  const kById = new Map(allK.map((k) => [k.id, k]));

  const itemVisible = (it: PosItem): boolean => {
    if (it.station_group_id != null) {
      return true;
    }
    if (it.kitchen_id == null) {
      return false;
    }
    const { resolvedId } = resolveKotTargetKitchenId(kById, it.kitchen_id, "FLOOR_LOCKED", null);
    if (resolvedId == null) {
      return false;
    }
    const kotKitchen = kById.get(resolvedId);
    return kotKitchen != null && kotKitchen.floorId === tableFloorId;
  };

  const categories = base.categories
    .map((c) => ({
      ...c,
      items: c.items.filter(itemVisible),
    }))
    .filter((c) => c.items.length > 0);
  const item_count = categories.reduce((acc, c) => acc + c.items.length, 0);
  return {
    ...base,
    categories,
    cache: { ...base.cache, item_count, category_count: categories.length },
  };
};

export const getPosMenuPayloadForRequest = (
  branchId: string,
  tableId: number | null | undefined,
  floorIdOverride: number | null | undefined = undefined
): PosDataPayload => {
  const base = getPosMenuPayload(branchId);
  const db = getDb();
  const cfg = db.select().from(kitchenConfig).where(eq(kitchenConfig.branchId, branchId)).get();
  if (!cfg || cfg.routingMode !== "FLOOR") {
    return base;
  }

  let effectiveFloor: number | null = null;
  if (floorIdOverride != null && Number.isInteger(floorIdOverride) && floorIdOverride > 0) {
    effectiveFloor = floorIdOverride;
  } else if (tableId != null && Number.isInteger(tableId) && tableId > 0) {
    const tbl = db
      .select({ floorId: restaurantTables.floorId, tblBranchId: restaurantTables.branchId })
      .from(restaurantTables)
      .where(eq(restaurantTables.id, tableId))
      .get();
    if (tbl && (tbl.tblBranchId == null || tbl.tblBranchId === branchId) && tbl.floorId != null) {
      effectiveFloor = tbl.floorId;
    }
  }

  if (effectiveFloor == null) {
    return base;
  }
  return filterPosDataByFloorLockedFloor(base, branchId, effectiveFloor);
};

export const invalidatePosDataCache = (branchId?: string): void => {
  if (branchId) {
    cachedPayloadByBranch.delete(branchId);
    return;
  }
  cachedPayloadByBranch.clear();
};

export const getPosMenuPayload = (branchId: string): PosDataPayload => {
  const hit = cachedPayloadByBranch.get(branchId);
  if (hit) {
    return hit;
  }
  const built = buildPosDataFromDb(branchId);
  cachedPayloadByBranch.set(branchId, built);
  return built;
};
