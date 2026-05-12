import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { categories, items, modifiers, variants } from "../db/schema/menu";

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
