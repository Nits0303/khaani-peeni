import { and, asc, eq } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { getDb } from "../db";
import {
  ingredients,
  items,
  modifierIngredients,
  orderItemModifiers,
  orderItems,
  recipeIngredients,
  stockLedger,
  variants,
} from "../db/schema";
import { recordSyncEvent } from "./sync-event";
import { emitToAll, emitToBranch } from "../socket/socket-registry";
import { normalizeIngredientNameKey } from "./ingredient-name";
import { ingredientSnapshots } from "./stock-ledger-snapshot";
import { batchReferenceSizeForUnit } from "./stock-batch-reference";

type Tx = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

const deductionNotes = (receiptId: number): string =>
  JSON.stringify({ deduction_event_id: `deduction-${receiptId}` });

const deductIngredient = (
  tx: Tx,
  ingredientId: number,
  delta: number,
  orderId: number,
  userId: number,
  receiptId: number,
  branchId?: string
): void => {
  if (delta <= 0) {
    return;
  }
  const ing = tx.select().from(ingredients).where(eq(ingredients.id, ingredientId)).get();
  if (!ing) {
    return;
  }
  const stockBefore = ing.currentStock;
  const stockAfter = stockBefore - delta;
  tx
    .update(ingredients)
    .set({ currentStock: stockAfter, updatedAt: new Date().toISOString() })
    .where(eq(ingredients.id, ingredientId))
    .run();
  // Always persist a normalized string branch_id so analytics / per-branch queries see
  // every deduction. Without this the column was silently NULL on insert and a later
  // boot-time backfill could rewrite it as `"1.0"` (REAL coercion), which breaks
  // exact-string matches.
  const normalizedBranchId =
    branchId == null ? null : String(branchId).replace(/\.0$/, "").trim() || null;
  tx
    .insert(stockLedger)
    .values({
      ingredientId,
      branchId: normalizedBranchId,
      ...ingredientSnapshots(ing),
      entryType: "DEDUCTION",
      quantityChange: -delta,
      stockBefore,
      stockAfter,
      referenceType: "ORDER",
      referenceId: orderId,
      performedBy: userId,
      notes: deductionNotes(receiptId),
    })
    .run();

  const dedPayload = {
    ingredient_id: ingredientId,
    quantity_change: -delta,
    new_current_stock: stockAfter,
    order_id: orderId,
    receipt_id: receiptId,
  };
  if (branchId) {
    emitToBranch(branchId, "STOCK_DEDUCTED", dedPayload);
  } else {
    emitToAll("STOCK_DEDUCTED", dedPayload);
  }
  recordSyncEvent({
    eventType: "STOCK_DEDUCTED",
    payload: dedPayload,
    deviceId: "local-server",
    userId,
  });

  if (stockAfter <= ing.lowStockThreshold) {
    const lowPayload = {
      ingredient_id: ingredientId,
      ingredient_name: ing.name,
      ingredientName: ing.name,
      current_stock: stockAfter,
      currentStock: stockAfter,
      threshold: ing.lowStockThreshold,
      low_stock_threshold: ing.lowStockThreshold,
      unit: ing.unit,
    };
    if (branchId) {
      emitToBranch(branchId, "LOW_STOCK_ALERT", lowPayload);
    } else {
      emitToAll("LOW_STOCK_ALERT", lowPayload);
    }
    recordSyncEvent({
      eventType: "LOW_STOCK_ALERT",
      payload: lowPayload,
      deviceId: "local-server",
      userId,
    });
  }

  if (stockAfter < 0) {
    if (branchId) {
      emitToBranch(branchId, "STOCK_INCONSISTENCY", {
        ingredient_id: ingredientId,
        ingredient_name: ing.name,
        ingredientName: ing.name,
        current_stock: stockAfter,
        currentStock: stockAfter,
        unit: ing.unit,
      });
    } else {
      emitToAll("STOCK_INCONSISTENCY", {
        ingredient_id: ingredientId,
        ingredient_name: ing.name,
        ingredientName: ing.name,
        current_stock: stockAfter,
        currentStock: stockAfter,
        unit: ing.unit,
      });
    }
  }
};

const primaryInternalRecipeVariantId = (tx: Tx, itemId: number): number | null => {
  const row = tx
    .select({ id: variants.id })
    .from(variants)
    .innerJoin(items, eq(variants.itemId, items.id))
    .where(
      and(
        eq(variants.itemId, itemId),
        eq(variants.isActive, 1),
        eq(variants.hasRecipe, 1),
        eq(items.showInMenu, 0)
      )
    )
    .orderBy(asc(variants.sortOrder))
    .limit(1)
    .get();
  return row?.id ?? null;
};

/** Consume `consumeUnits` of internal item production (same units as linked stock ingredient batch reference). */
const deductInternalItemExpansion = (
  tx: Tx,
  internalItemId: number,
  consumeUnits: number,
  orderId: number,
  userId: number,
  receiptId: number,
  branchId?: string
): void => {
  if (consumeUnits <= 0) {
    return;
  }
  const vid = primaryInternalRecipeVariantId(tx, internalItemId);
  if (vid == null) {
    return;
  }
  const item = tx.select().from(items).where(eq(items.id, internalItemId)).get();
  if (!item) {
    return;
  }
  const stockIng = tx
    .select()
    .from(ingredients)
    .where(eq(ingredients.nameKey, normalizeIngredientNameKey(item.name)))
    .get();
  const ref = stockIng ? batchReferenceSizeForUnit(stockIng.unit) : 1;
  const factor = consumeUnits / ref;
  const lines = tx.select().from(recipeIngredients).where(eq(recipeIngredients.variantId, vid)).all();
  for (const line of lines) {
    if (line.ingredientId != null) {
      deductIngredient(tx, line.ingredientId, line.quantity * factor, orderId, userId, receiptId, branchId);
    } else if (line.internalItemId != null) {
      deductInternalItemExpansion(tx, line.internalItemId, line.quantity * factor, orderId, userId, receiptId, branchId);
    }
  }
};

const deductRecipeForVariant = (
  tx: Tx,
  variantId: number,
  orderItemQty: number,
  orderId: number,
  userId: number,
  receiptId: number,
  branchId?: string
): void => {
  const v = tx.select().from(variants).where(eq(variants.id, variantId)).get();
  if (!v || v.hasRecipe !== 1) {
    return;
  }
  const lines = tx.select().from(recipeIngredients).where(eq(recipeIngredients.variantId, variantId)).all();
  for (const line of lines) {
    const need = line.quantity * orderItemQty;
    if (line.ingredientId != null) {
      deductIngredient(tx, line.ingredientId, need, orderId, userId, receiptId, branchId);
    } else if (line.internalItemId != null) {
      deductInternalItemExpansion(tx, line.internalItemId, need, orderId, userId, receiptId, branchId);
    }
  }
};

/**
 * Runs in its own DB transaction; failures are logged, receipt is never rolled back.
 * Idempotent per order: skips if any ORDER ledger row exists for this order_id.
 */
export const runStockDeductionForOrder = (
  orderId: number,
  receiptId: number,
  billedByUserId: number,
  branchId?: string
): void => {
  try {
    const db = getDb();
    db.transaction((tx) => {
      const dup = tx
        .select({ id: stockLedger.id })
        .from(stockLedger)
        .where(and(eq(stockLedger.referenceType, "ORDER"), eq(stockLedger.referenceId, orderId)))
        .limit(1)
        .get();
      if (dup) {
        console.warn("[stock-deduction] skip duplicate deduction for order", orderId);
        return;
      }

      const itemsRows = tx
        .select()
        .from(orderItems)
        .where(and(eq(orderItems.orderId, orderId), eq(orderItems.isCancelled, 0)))
        .orderBy(asc(orderItems.id))
        .all();
      for (const it of itemsRows) {
        deductRecipeForVariant(tx, it.variantId, it.quantity, orderId, billedByUserId, receiptId, branchId);
        const mods = tx.select().from(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, it.id)).all();
        for (const m of mods) {
          const ming = tx.select().from(modifierIngredients).where(eq(modifierIngredients.modifierId, m.modifierId)).all();
          for (const line of ming) {
            if (line.ingredientId != null) {
              const need = line.quantity * m.quantity * it.quantity;
              deductIngredient(tx, line.ingredientId, need, orderId, billedByUserId, receiptId, branchId);
            } else if (line.internalItemId != null) {
              const need = line.quantity * m.quantity * it.quantity;
              deductInternalItemExpansion(
                tx,
                line.internalItemId,
                need,
                orderId,
                billedByUserId,
                receiptId,
                branchId
              );
            }
          }
        }
      }
    });
  } catch (e) {
    console.error("[stock-deduction] failed", e);
    if (branchId) {
      emitToBranch(branchId, "STOCK_INCONSISTENCY", {
        ingredient_name: "Stock deduction batch",
        ingredientName: "Stock deduction batch",
        current_stock: "",
        currentStock: "",
        unit: "",
      });
      return;
    }
    emitToAll("STOCK_INCONSISTENCY", {
      ingredient_name: "Stock deduction batch",
      ingredientName: "Stock deduction batch",
      current_stock: "",
      currentStock: "",
      unit: "",
    });
  }
};
