import { Router } from "express";
import type { Request } from "express";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { getDb, getSqlite } from "../db";
import { outletConfig } from "../db/schema";
import {
  ingredientCategories,
  ingredients,
  items,
  modifierIngredients,
  modifiers,
  recipeIngredients,
  recipeTemplateLines,
  recipeTemplates,
  stockLedger,
  suppliers,
  users,
  variants,
  wastageLog,
} from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { toDisplayName } from "../lib/display-name";
import { normalizeIngredientNameKey } from "../lib/ingredient-name";
import { ingredientSnapshots } from "../lib/stock-ledger-snapshot";
import { applyStarterPackLines, buildStarterPackLines } from "../lib/starter-packs";
import { batchReferenceSizeForUnit } from "../lib/stock-batch-reference";
import { checkPermission } from "../lib/permissions";
import { emitMenuChanged } from "../lib/menu-events";
import { recordSyncEvent, recordSyncEventFromRequest } from "../lib/sync-event";
import { emitToAll, emitToBranch } from "../socket/socket-registry";

type Tx = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

const productionDeductionRecursive = (
  tx: Tx,
  internalItemId: number,
  consumeUnits: number,
  userId: number,
  touched: Set<number>,
  deductions: { name: string; quantity: number; unit: string }[],
  inwardIngredientId: number,
  productionName: string,
  branchId: string | null
): void => {
  if (consumeUnits <= 0) {
    return;
  }
  const item = tx.select().from(items).where(eq(items.id, internalItemId)).get();
  if (!item) {
    return;
  }
  const vid = tx
    .select({ id: variants.id })
    .from(variants)
    .where(and(eq(variants.itemId, internalItemId), eq(variants.hasRecipe, 1), eq(variants.isActive, 1)))
    .orderBy(asc(variants.sortOrder))
    .limit(1)
    .get();
  if (!vid) {
    return;
  }
  const stockIng = tx
    .select()
    .from(ingredients)
    .where(eq(ingredients.nameKey, normalizeIngredientNameKey(item.name)))
    .get();
  const ref = stockIng ? batchReferenceSizeForUnit(stockIng.unit) : 1;
  const factor = consumeUnits / ref;
  const lines = tx.select().from(recipeIngredients).where(eq(recipeIngredients.variantId, vid.id)).all();
  for (const line of lines) {
    if (line.ingredientId != null) {
      const need = line.quantity * factor;
      const raw = tx.select().from(ingredients).where(eq(ingredients.id, line.ingredientId)).get();
      if (!raw) {
        continue;
      }
      const rb = raw.currentStock;
      const ra = rb - need;
      tx
        .update(ingredients)
        .set({ currentStock: ra, updatedAt: new Date().toISOString() })
        .where(eq(ingredients.id, raw.id))
        .run();
      tx
        .insert(stockLedger)
        .values({
          branchId,
          ingredientId: raw.id,
          ...ingredientSnapshots(raw),
          entryType: "DEDUCTION",
          quantityChange: -need,
          stockBefore: rb,
          stockAfter: ra,
          referenceType: "MANUAL",
          referenceId: null,
          performedBy: userId,
          notes: JSON.stringify({
            production_of: productionName,
            inward_ingredient_id: inwardIngredientId,
          }),
        })
        .run();
      touched.add(raw.id);
      deductions.push({ name: raw.name, quantity: need, unit: raw.unit });
    } else if (line.internalItemId != null) {
      productionDeductionRecursive(
        tx,
        line.internalItemId,
        line.quantity * factor,
        userId,
        touched,
        deductions,
        inwardIngredientId,
        productionName,
        branchId
      );
    }
  }
};

const router = Router();

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const has = (req: Request, p: string): boolean => Boolean(req.auth?.permissions?.includes(p));
const requireBranchId = (req: Request, res: Parameters<typeof sendError>[0]): string | null => {
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return branchId;
};

const canViewIngredients = (req: Request): boolean => has(req, "ACCESS_STOCK") || has(req, "CAN_LOG_WASTAGE");

const emitStockAlertsForIngredient = (ingredientId: number, branchId?: string): void => {
  const db = getDb();
  const ing = db.select().from(ingredients).where(eq(ingredients.id, ingredientId)).get();
  if (!ing) {
    return;
  }
  if (ing.currentStock <= ing.lowStockThreshold) {
    const lowPayload = {
      ingredient_id: ing.id,
      ingredient_name: ing.name,
      ingredientName: ing.name,
      current_stock: ing.currentStock,
      currentStock: ing.currentStock,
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
      deviceId: "system",
      userId: null,
    });
  }
  if (ing.currentStock < 0) {
    if (branchId) {
      emitToBranch(branchId, "STOCK_INCONSISTENCY", {
        ingredient_id: ing.id,
        ingredient_name: ing.name,
        ingredientName: ing.name,
        current_stock: ing.currentStock,
        currentStock: ing.currentStock,
        unit: ing.unit,
      });
    } else {
      emitToAll("STOCK_INCONSISTENCY", {
        ingredient_id: ing.id,
        ingredient_name: ing.name,
        ingredientName: ing.name,
        current_stock: ing.currentStock,
        currentStock: ing.currentStock,
        unit: ing.unit,
      });
    }
  }
};

const clampLedgerRange = (from: string, to: string): { from: string; to: string } => {
  let df = new Date(`${from}T00:00:00Z`);
  let dt = new Date(`${to}T00:00:00Z`);
  if (df > dt) {
    const t = df;
    df = dt;
    dt = t;
  }
  const spanDays = Math.floor((dt.getTime() - df.getTime()) / 86400000) + 1;
  if (spanDays > 31) {
    df = new Date(dt.getTime() - (31 - 1) * 86400000);
  }
  return { from: df.toISOString().slice(0, 10), to: dt.toISOString().slice(0, 10) };
};

router.get("/ingredients", (req, res) => {
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  if (!canViewIngredients(req)) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  const activeOnlyRaw = req.query.active_only;
  const activeOnly = activeOnlyRaw === undefined || activeOnlyRaw === "true" || activeOnlyRaw === "1";
  const searchQ = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const sqlite = getSqlite();
  const params: unknown[] = [];
  const where: string[] = ["i.branch_id = ?"];
  params.push(branchId);
  if (activeOnly) {
    where.push("i.is_active = 1");
  }
  if (searchQ.length >= 2) {
    where.push("i.name LIKE ?");
    params.push(`%${searchQ.replace(/%/g, "").replace(/_/g, "")}%`);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = sqlite
    .prepare(
      `SELECT
        i.id,
        i.name,
        i.unit,
        i.category_id,
        c.name AS category_name,
        i.current_stock,
        i.low_stock_threshold,
        i.is_active,
        (SELECT MAX(sl.created_at) FROM stock_ledger sl WHERE sl.ingredient_id = i.id) AS last_ledger_at
      FROM ingredients i
      LEFT JOIN ingredient_categories c ON c.id = i.category_id
      ${whereSql}
      ORDER BY i.name ASC`
    )
    .all(...params) as {
    id: number;
    name: string;
    unit: string;
    category_id: number | null;
    category_name: string | null;
    current_stock: number;
    low_stock_threshold: number;
    is_active: number;
    last_ledger_at: string | null;
  }[];

  sendSuccess(
    res,
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      unit: r.unit,
      category_id: r.category_id,
      category_name: r.category_name,
      current_stock: r.current_stock,
      low_stock_threshold: r.low_stock_threshold,
      is_active: Boolean(r.is_active),
      last_updated: r.last_ledger_at,
    }))
  );
});

router.post("/ingredients", (req, res) => {
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
  const unit = typeof body.unit === "string" ? body.unit.trim() : "";
  const allowedUnits = new Set(["grams", "ml", "pcs", "kg", "litre"]);
  const initialStock = body.initial_stock != null ? Number(body.initial_stock) : 0;
  const lowTh = body.low_stock_threshold != null ? Number(body.low_stock_threshold) : 0;
  const categoryIdRaw = body.category_id;
  const categoryId =
    categoryIdRaw !== undefined && categoryIdRaw !== null && String(categoryIdRaw) !== ""
      ? Number(categoryIdRaw)
      : null;
  if (!name) {
    sendError(res, 400, "VALIDATION_ERROR", "Ingredient name is required.");
    return;
  }
  if (!unit || !allowedUnits.has(unit)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid unit.");
    return;
  }
  if (!Number.isFinite(initialStock) || initialStock < 0) {
    sendError(res, 400, "VALIDATION_ERROR", "initial_stock must be zero or positive.");
    return;
  }
  if (!Number.isFinite(lowTh) || lowTh < 0) {
    sendError(res, 400, "VALIDATION_ERROR", "low_stock_threshold must be zero or positive.");
    return;
  }
  if (categoryId !== null && !Number.isInteger(categoryId)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid category_id.");
    return;
  }

  const db = getDb();
  const nameKey = normalizeIngredientNameKey(name);
  const dup = db
    .select({ id: ingredients.id })
    .from(ingredients)
    .where(and(eq(ingredients.nameKey, nameKey), eq(ingredients.branchId, branchId)))
    .get();
  if (dup) {
    sendError(res, 400, "DUPLICATE", "An ingredient with this name already exists (matching is case-insensitive).");
    return;
  }
  if (categoryId !== null) {
    const cat = db.select({ id: ingredientCategories.id }).from(ingredientCategories).where(eq(ingredientCategories.id, categoryId)).get();
    if (!cat) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid ingredient category.");
      return;
    }
  }

  try {
    const created = db.transaction((tx) => {
      const ins = tx
        .insert(ingredients)
        .values({
          branchId,
          name,
          nameKey,
          unit,
          categoryId: categoryId ?? undefined,
          currentStock: initialStock,
          lowStockThreshold: lowTh,
          isActive: 1,
          updatedAt: new Date().toISOString(),
        })
        .returning()
        .get();
      if (!ins) {
        throw new Error("INSERT_FAILED");
      }
      if (initialStock > 0) {
        tx
          .insert(stockLedger)
          .values({
            branchId,
            ingredientId: ins.id,
            ...ingredientSnapshots(ins),
            entryType: "INWARD",
            quantityChange: initialStock,
            stockBefore: 0,
            stockAfter: initialStock,
            referenceType: "MANUAL",
            referenceId: null,
            performedBy: userId,
            notes: "Initial stock on create",
          })
          .run();
      }
      insertAuditLog({
        userId,
        action: "INGREDIENT_CREATED",
        entityType: "ingredient",
        entityId: ins.id,
        oldValue: null,
        newValue: { name, unit, initial_stock: initialStock, low_stock_threshold: lowTh },
      });
      return ins;
    });

    emitStockAlertsForIngredient(created.id, req.branch?.id);
    sendSuccess(res, {
      ingredient: {
        id: created.id,
        name: created.name,
        unit: created.unit,
        category_id: created.categoryId ?? null,
        current_stock: created.currentStock,
        low_stock_threshold: created.lowStockThreshold,
        is_active: Boolean(created.isActive),
        last_updated: initialStock > 0 ? new Date().toISOString() : null,
      },
    });
  } catch (e) {
    console.error("[stock/ingredients POST]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not create ingredient.");
  }
});

router.put("/ingredients/:id", (req, res) => {
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid ingredient id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const nameRaw = body.name;
  const unitRaw = body.unit;
  const lowRaw = body.low_stock_threshold;
  const activeRaw = body.is_active;
  const categoryRaw = body.category_id;

  const touchesName = typeof nameRaw === "string";
  const touchesUnit = typeof unitRaw === "string";
  const touchesActive = typeof activeRaw === "boolean";
  const touchesLow = lowRaw !== undefined && lowRaw !== null;
  const touchesCategory = Object.prototype.hasOwnProperty.call(body, "category_id");

  const fullEdit = touchesName || touchesUnit || touchesActive || touchesCategory;
  if (fullEdit && !has(req, "CAN_ADD_STOCK")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  if (touchesLow && !has(req, "CAN_ADD_STOCK") && !has(req, "ACCESS_STOCK")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  if (!fullEdit && !touchesLow) {
    sendError(res, 400, "VALIDATION_ERROR", "No updates provided.");
    return;
  }

  const db = getDb();
  const prev = db.select().from(ingredients).where(eq(ingredients.id, id)).get();
  if (!prev) {
    sendError(res, 404, "NOT_FOUND", "Ingredient not found.");
    return;
  }

  const allowedUnits = new Set(["grams", "ml", "pcs", "kg", "litre"]);
  const nextName = touchesName ? toDisplayName(String(nameRaw)) : prev.name;
  const nextUnit = touchesUnit ? String(unitRaw).trim() : prev.unit;
  if (touchesUnit && !allowedUnits.has(nextUnit)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid unit.");
    return;
  }
  const nextLow = touchesLow ? Number(lowRaw) : prev.lowStockThreshold;
  if (touchesLow && (!Number.isFinite(nextLow) || nextLow < 0)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid low_stock_threshold.");
    return;
  }
  const nextActive = touchesActive ? (activeRaw ? 1 : 0) : prev.isActive;

  let nextCategoryId = prev.categoryId ?? null;
  if (touchesCategory) {
    if (categoryRaw === null) {
      nextCategoryId = null;
    } else {
      const cid = Number(categoryRaw);
      if (!Number.isInteger(cid)) {
        sendError(res, 400, "VALIDATION_ERROR", "Invalid category_id.");
        return;
      }
      const cat = db.select({ id: ingredientCategories.id }).from(ingredientCategories).where(eq(ingredientCategories.id, cid)).get();
      if (!cat) {
        sendError(res, 400, "VALIDATION_ERROR", "Invalid ingredient category.");
        return;
      }
      nextCategoryId = cid;
    }
  }

  const nextNameKey =
    touchesName && nextName !== prev.name ? normalizeIngredientNameKey(nextName) : prev.nameKey;
  if (touchesName && nextNameKey !== prev.nameKey) {
    const dup = db.select({ id: ingredients.id }).from(ingredients).where(eq(ingredients.nameKey, nextNameKey)).get();
    if (dup && dup.id !== id) {
      sendError(res, 400, "DUPLICATE", "An ingredient with this name already exists (matching is case-insensitive).");
      return;
    }
  }

  db.update(ingredients)
    .set({
      name: nextName,
      nameKey: nextNameKey,
      unit: nextUnit,
      categoryId: nextCategoryId ?? undefined,
      lowStockThreshold: nextLow,
      isActive: nextActive,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(ingredients.id, id))
    .run();

  const after = db.select().from(ingredients).where(eq(ingredients.id, id)).get();
  if (!after) {
    sendError(res, 500, "SERVER_ERROR", "Update failed.");
    return;
  }

  insertAuditLog({
    userId,
    action: "INGREDIENT_UPDATED",
    entityType: "ingredient",
    entityId: id,
    oldValue: {
      name: prev.name,
      unit: prev.unit,
      low_stock_threshold: prev.lowStockThreshold,
      is_active: prev.isActive,
    },
    newValue: {
      name: after.name,
      unit: after.unit,
      category_id: after.categoryId,
      low_stock_threshold: after.lowStockThreshold,
      is_active: after.isActive,
    },
  });

  emitStockAlertsForIngredient(id, req.branch?.id);
  sendSuccess(res, {
    ingredient: {
      id: after.id,
      name: after.name,
      unit: after.unit,
      category_id: after.categoryId ?? null,
      current_stock: after.currentStock,
      low_stock_threshold: after.lowStockThreshold,
      is_active: Boolean(after.isActive),
    },
  });
});

router.delete("/ingredients/:id", (req, res) => {
  if (!has(req, "CAN_ADD_STOCK")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid ingredient id.");
    return;
  }

  const db = getDb();
  const prev = db.select().from(ingredients).where(eq(ingredients.id, id)).get();
  if (!prev) {
    sendError(res, 404, "NOT_FOUND", "Ingredient not found.");
    return;
  }

  const recipeRef = db
    .select({ id: recipeIngredients.id })
    .from(recipeIngredients)
    .where(eq(recipeIngredients.ingredientId, id))
    .limit(1)
    .get();
  const modifierRef = db
    .select({ id: modifierIngredients.id })
    .from(modifierIngredients)
    .where(eq(modifierIngredients.ingredientId, id))
    .limit(1)
    .get();
  const templateRef = db
    .select({ id: recipeTemplateLines.id })
    .from(recipeTemplateLines)
    .where(eq(recipeTemplateLines.ingredientId, id))
    .limit(1)
    .get();

  if (recipeRef || modifierRef || templateRef) {
    sendError(
      res,
      409,
      "INGREDIENT_IN_USE",
      "This ingredient cannot be deleted while it appears in a recipe or modifier, or in a recipe template. Remove it from those places first, or mark it inactive instead."
    );
    return;
  }

  const sqlite = getSqlite();
  sqlite.transaction(() => {
    sqlite
      .prepare(
        `UPDATE stock_ledger SET
          ingredient_name_snapshot = COALESCE(ingredient_name_snapshot, ?),
          ingredient_unit_snapshot = COALESCE(ingredient_unit_snapshot, ?)
        WHERE ingredient_id = ?`
      )
      .run(prev.name, prev.unit, id);
    sqlite
      .prepare(
        `UPDATE wastage_log SET
          ingredient_name_snapshot = COALESCE(ingredient_name_snapshot, ?),
          ingredient_unit_snapshot = COALESCE(ingredient_unit_snapshot, ?)
        WHERE ingredient_id = ?`
      )
      .run(prev.name, prev.unit, id);
    db.delete(ingredients).where(eq(ingredients.id, id)).run();
  })();

  insertAuditLog({
    userId,
    action: "INGREDIENT_DELETED",
    entityType: "ingredient",
    entityId: id,
    oldValue: { name: prev.name, unit: prev.unit },
    newValue: null,
  });

  sendSuccess(res, { deleted: true });
});

router.get("/ingredients/:id/usages", (req, res) => {
  if (!canViewIngredients(req)) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid ingredient id.");
    return;
  }
  const db = getDb();
  const ing = db.select().from(ingredients).where(eq(ingredients.id, id)).get();
  if (!ing) {
    sendError(res, 404, "NOT_FOUND", "Ingredient not found.");
    return;
  }

  const variantRows = db
    .select({
      variantId: recipeIngredients.variantId,
      variantName: variants.name,
      itemId: items.id,
      itemName: items.name,
    })
    .from(recipeIngredients)
    .innerJoin(variants, eq(recipeIngredients.variantId, variants.id))
    .innerJoin(items, eq(variants.itemId, items.id))
    .where(eq(recipeIngredients.ingredientId, id))
    .all();

  const seenV = new Set<number>();
  const variantUsages: { variant_id: number; variant_name: string; item_id: number; item_name: string }[] = [];
  for (const r of variantRows) {
    if (seenV.has(r.variantId)) {
      continue;
    }
    seenV.add(r.variantId);
    variantUsages.push({
      variant_id: r.variantId,
      variant_name: r.variantName,
      item_id: r.itemId,
      item_name: r.itemName,
    });
  }

  const modifierRows = db
    .select({
      modifierId: modifierIngredients.modifierId,
      modifierName: modifiers.name,
      itemId: items.id,
      itemName: items.name,
    })
    .from(modifierIngredients)
    .innerJoin(modifiers, eq(modifierIngredients.modifierId, modifiers.id))
    .innerJoin(items, eq(modifiers.itemId, items.id))
    .where(eq(modifierIngredients.ingredientId, id))
    .all();

  const seenM = new Set<number>();
  const modifierUsages: { modifier_id: number; modifier_name: string; item_id: number; item_name: string }[] = [];
  for (const r of modifierRows) {
    if (seenM.has(r.modifierId)) {
      continue;
    }
    seenM.add(r.modifierId);
    modifierUsages.push({
      modifier_id: r.modifierId,
      modifier_name: r.modifierName,
      item_id: r.itemId,
      item_name: r.itemName,
    });
  }

  const templateRows = db
    .select({
      templateId: recipeTemplateLines.templateId,
      templateName: recipeTemplates.name,
    })
    .from(recipeTemplateLines)
    .innerJoin(recipeTemplates, eq(recipeTemplateLines.templateId, recipeTemplates.id))
    .where(eq(recipeTemplateLines.ingredientId, id))
    .all();

  const seenT = new Set<number>();
  const templateUsages: { template_id: number; template_name: string }[] = [];
  for (const r of templateRows) {
    if (seenT.has(r.templateId)) {
      continue;
    }
    seenT.add(r.templateId);
    templateUsages.push({ template_id: r.templateId, template_name: r.templateName });
  }

  const ledgerRef = db.select({ id: stockLedger.id }).from(stockLedger).where(eq(stockLedger.ingredientId, id)).limit(1).get();
  const wastageRef = db.select({ id: wastageLog.id }).from(wastageLog).where(eq(wastageLog.ingredientId, id)).limit(1).get();

  sendSuccess(res, {
    ingredient_id: id,
    ingredient_name: ing.name,
    variants: variantUsages,
    modifiers: modifierUsages,
    templates: templateUsages,
    has_ledger: Boolean(ledgerRef),
    has_wastage: Boolean(wastageRef),
  });
});

router.post("/ingredients/:id/remove-from-recipe-uses", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid ingredient id.");
    return;
  }

  const db = getDb();
  const ingredient = db.select().from(ingredients).where(eq(ingredients.id, id)).get();
  if (!ingredient) {
    sendError(res, 404, "NOT_FOUND", "Ingredient not found.");
    return;
  }

  const vRows = db.select({ variantId: recipeIngredients.variantId }).from(recipeIngredients).where(eq(recipeIngredients.ingredientId, id)).all();
  const variantIdsAffected = [...new Set(vRows.map((r) => r.variantId))];

  const mRows = db.select({ modifierId: modifierIngredients.modifierId }).from(modifierIngredients).where(eq(modifierIngredients.ingredientId, id)).all();
  const modifierIdsAffected = [...new Set(mRows.map((r) => r.modifierId))];

  const templateLineCount = db
    .select({ id: recipeTemplateLines.id })
    .from(recipeTemplateLines)
    .where(eq(recipeTemplateLines.ingredientId, id))
    .all().length;

  const sqlite = getSqlite();
  sqlite.transaction(() => {
    db.delete(recipeTemplateLines).where(eq(recipeTemplateLines.ingredientId, id)).run();
    db.delete(recipeIngredients).where(eq(recipeIngredients.ingredientId, id)).run();
    db.delete(modifierIngredients).where(eq(modifierIngredients.ingredientId, id)).run();

    for (const vid of variantIdsAffected) {
      const remaining = db
        .select({ id: recipeIngredients.id })
        .from(recipeIngredients)
        .where(eq(recipeIngredients.variantId, vid))
        .all().length;
      db.update(variants)
        .set({ hasRecipe: remaining > 0 ? 1 : 0, updatedAt: sql`(datetime('now'))` })
        .where(eq(variants.id, vid))
        .run();
    }
  })();

  for (const vid of variantIdsAffected) {
    emitMenuChanged("variant", vid, "RECIPE_UPDATED");
  }
  for (const mid of modifierIdsAffected) {
    emitMenuChanged("modifier", mid, "INGREDIENTS_UPDATED");
  }

  insertAuditLog({
    userId,
    action: "INGREDIENT_STRIPPED_FROM_MENUS",
    entityType: "ingredient",
    entityId: id,
    oldValue: { name: ingredient.name },
    newValue: {
      variant_ids: variantIdsAffected,
      modifier_ids: modifierIdsAffected,
      template_lines_removed: templateLineCount,
    },
  });

  sendSuccess(res, {
    removed_variants: variantIdsAffected.length,
    removed_modifiers: modifierIdsAffected.length,
    removed_template_lines: templateLineCount,
  });
});

router.post("/ingredients/:id/inward", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid ingredient id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const qty = Number(body.quantity);
  const notes = typeof body.notes === "string" ? body.notes.trim() : "";
  if (!Number.isFinite(qty) || qty <= 0) {
    sendError(res, 400, "VALIDATION_ERROR", "quantity must be greater than zero.");
    return;
  }

  const db = getDb();
  const branchId = req.branch?.id ?? null;
  type DeductionLine = { name: string; quantity: number; unit: string };
  const deductions: DeductionLine[] = [];
  const touched = new Set<number>();

  try {
    const result = db.transaction((tx) => {
      const ing = tx.select().from(ingredients).where(eq(ingredients.id, id)).get();
      if (!ing || ing.isActive !== 1) {
        throw new Error("NOT_FOUND");
      }
      const before = ing.currentStock;
      const after = before + qty;
      tx
        .update(ingredients)
        .set({ currentStock: after, updatedAt: new Date().toISOString() })
        .where(eq(ingredients.id, id))
        .run();
      tx
        .insert(stockLedger)
        .values({
          branchId,
          ingredientId: id,
          ...ingredientSnapshots(ing),
          entryType: "INWARD",
          quantityChange: qty,
          stockBefore: before,
          stockAfter: after,
          referenceType: "MANUAL",
          referenceId: null,
          performedBy: userId,
          notes: notes || null,
        })
        .run();
      touched.add(id);

      const internalItem = tx
        .select()
        .from(items)
        .where(and(eq(items.name, ing.name), eq(items.showInMenu, 0), eq(items.isActive, 1)))
        .get();

      if (internalItem) {
        productionDeductionRecursive(tx, internalItem.id, qty, userId, touched, deductions, id, ing.name, branchId);
      }

      insertAuditLog({
        userId,
        action: "STOCK_INWARD",
        entityType: "ingredient",
        entityId: id,
        oldValue: { current_stock: before },
        newValue: { current_stock: after, quantity_in: qty, production_deductions: deductions.length },
      });

      const updated = tx.select().from(ingredients).where(eq(ingredients.id, id)).get();
      if (!updated) {
        throw new Error("NOT_FOUND");
      }
      return updated;
    });

    for (const tid of touched) {
      emitStockAlertsForIngredient(tid, req.branch?.id);
    }

    sendSuccess(res, {
      ingredient: {
        id: result.id,
        name: result.name,
        unit: result.unit,
        current_stock: result.currentStock,
        low_stock_threshold: result.lowStockThreshold,
        is_active: Boolean(result.isActive),
      },
      production_deductions: deductions,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "NOT_FOUND") {
      sendError(res, 404, "NOT_FOUND", "Ingredient not found.");
      return;
    }
    console.error("[stock/inward]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not add stock.");
  }
});

router.post("/wastage", (req, res) => {
  if (!checkPermission(req, res, "CAN_LOG_WASTAGE")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const ingredientId = Number(body.ingredient_id);
  const qty = Number(body.quantity);
  const reasonCode = typeof body.reason === "string" ? body.reason.trim() : "";
  const reasonDetail =
    typeof body.reason_detail === "string" ? body.reason_detail.trim().slice(0, 200) : "";
  const presetReasons = new Set(["DROPPED", "EXPIRED", "BURNT", "CUSTOMER_RETURN", "OTHER"]);
  if (!Number.isInteger(ingredientId)) {
    sendError(res, 400, "VALIDATION_ERROR", "ingredient_id is required.");
    return;
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    sendError(res, 400, "VALIDATION_ERROR", "quantity must be greater than zero.");
    return;
  }
  if (!reasonCode || !presetReasons.has(reasonCode)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid wastage reason.");
    return;
  }
  if (reasonCode === "OTHER" && !reasonDetail) {
    sendError(res, 400, "VALIDATION_ERROR", "Please describe the reason for wastage.");
    return;
  }
  const reason = reasonCode === "OTHER" ? reasonDetail : reasonCode;

  const db = getDb();
  const branchId = req.branch?.id ?? null;
  const staff = db.select({ name: users.name }).from(users).where(eq(users.id, userId)).get();

  try {
    const out = db.transaction((tx) => {
      const ing = tx.select().from(ingredients).where(eq(ingredients.id, ingredientId)).get();
      if (!ing || ing.isActive !== 1) {
        throw new Error("NOT_FOUND");
      }
      const before = ing.currentStock;
      const after = before - qty;
      const wl = tx
        .insert(wastageLog)
        .values({
          branchId,
          ingredientId,
          ...ingredientSnapshots(ing),
          quantity: qty,
          reason,
          loggedBy: userId,
        })
        .returning()
        .get();
      if (!wl) {
        throw new Error("INSERT_FAILED");
      }
      tx
        .update(ingredients)
        .set({ currentStock: after, updatedAt: new Date().toISOString() })
        .where(eq(ingredients.id, ingredientId))
        .run();
      tx
        .insert(stockLedger)
        .values({
          branchId,
          ingredientId,
          ...ingredientSnapshots(ing),
          entryType: "WASTAGE",
          quantityChange: -qty,
          stockBefore: before,
          stockAfter: after,
          referenceType: "WASTAGE_LOG",
          referenceId: wl.id,
          performedBy: userId,
          notes: reason,
        })
        .run();

      insertAuditLog({
        userId,
        action: "STOCK_WASTAGE_LOGGED",
        entityType: "ingredient",
        entityId: ingredientId,
        oldValue: { current_stock: before },
        newValue: { current_stock: after, quantity: qty, reason, wastage_log_id: wl.id },
      });

      const updated = tx.select().from(ingredients).where(eq(ingredients.id, ingredientId)).get();
      if (!updated) {
        throw new Error("NOT_FOUND");
      }
      return { updated, wastage: wl };
    });

    emitStockAlertsForIngredient(ingredientId, req.branch?.id);

    const wastagePayload = {
      ingredient_id: ingredientId,
      ingredient_name: out.updated.name,
      ingredientName: out.updated.name,
      quantity: qty,
      unit: out.updated.unit,
      reason,
      user_name: staff?.name ?? "Staff",
      userName: staff?.name ?? "Staff",
      new_current_stock: out.updated.currentStock,
    };
    if (req.branch?.id) {
      emitToBranch(req.branch.id, "WASTAGE_LOGGED", wastagePayload);
    } else {
      emitToAll("WASTAGE_LOGGED", wastagePayload);
    }
    recordSyncEventFromRequest(req, "WASTAGE_LOGGED", wastagePayload);

    sendSuccess(res, {
      ingredient: {
        id: out.updated.id,
        name: out.updated.name,
        unit: out.updated.unit,
        current_stock: out.updated.currentStock,
        low_stock_threshold: out.updated.lowStockThreshold,
        is_active: Boolean(out.updated.isActive),
      },
      wastage_log: {
        id: out.wastage.id,
        ingredient_id: out.wastage.ingredientId,
        quantity: out.wastage.quantity,
        reason: out.wastage.reason,
        created_at: out.wastage.createdAt,
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "NOT_FOUND") {
      sendError(res, 404, "NOT_FOUND", "Ingredient not found.");
      return;
    }
    console.error("[stock/wastage]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not log wastage.");
  }
});

router.get("/ledger", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_STOCK")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const ingredientIdQ = req.query.ingredient_id != null ? Number.parseInt(String(req.query.ingredient_id), 10) : NaN;
  const ingredientFilter = Number.isInteger(ingredientIdQ) ? ingredientIdQ : null;
  const entryTypeRaw = typeof req.query.entry_type === "string" ? req.query.entry_type.trim() : "";
  const types = entryTypeRaw
    ? entryTypeRaw
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    : ["INWARD", "DEDUCTION", "WASTAGE", "ADJUSTMENT"];
  const dateFromQ = typeof req.query.date_from === "string" ? req.query.date_from.trim() : "";
  const dateToQ = typeof req.query.date_to === "string" ? req.query.date_to.trim() : "";
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? "25"), 10) || 25));
  const offset = (page - 1) * limit;

  const today = new Date().toISOString().slice(0, 10);
  let from = dateFromQ && /^\d{4}-\d{2}-\d{2}$/.test(dateFromQ) ? dateFromQ : today;
  let to = dateToQ && /^\d{4}-\d{2}-\d{2}$/.test(dateToQ) ? dateToQ : today;
  ({ from, to } = clampLedgerRange(from, to));

  const sqlite = getSqlite();
  // Stock-ledger rows carry the originating branch id; the lex form (`"42"`)
  // and the legacy "42.0" form both have to be matched because some old rows
  // pre-date migration 0026 (see `branchEqLex` in analytics.ts).
  const branchIdNorm = String(branchId).replace(/\.0$/, "").trim();
  const params: unknown[] = [];
  const where: string[] = [
    `date(sl.created_at) >= date(?)`,
    `date(sl.created_at) <= date(?)`,
    `(sl.branch_id = ? OR sl.branch_id = ?)`,
  ];
  params.push(from, to, branchIdNorm, `${branchIdNorm}.0`);
  if (ingredientFilter != null) {
    where.push("sl.ingredient_id = ?");
    params.push(ingredientFilter);
  }
  if (types.length > 0 && types.length < 4) {
    const ph = types.map(() => "?").join(",");
    where.push(`sl.entry_type IN (${ph})`);
    params.push(...types);
  }

  const whereSql = where.join(" AND ");
  const countRow = sqlite.prepare(`SELECT COUNT(*) AS c FROM stock_ledger sl WHERE ${whereSql}`).get(...params) as {
    c: number;
  };
  const total = countRow?.c ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / limit));

  const rows = sqlite
    .prepare(
      `SELECT sl.id, sl.ingredient_id, sl.entry_type, sl.quantity_change, sl.stock_before, sl.stock_after,
              sl.reference_type, sl.reference_id, sl.notes, sl.created_at,
              COALESCE(NULLIF(TRIM(i.name), ''), NULLIF(TRIM(sl.ingredient_name_snapshot), ''), '(Removed)') AS ingredient_name,
              COALESCE(NULLIF(TRIM(i.unit), ''), NULLIF(TRIM(sl.ingredient_unit_snapshot), ''), '') AS ingredient_unit,
              u.name AS performed_by_name
       FROM stock_ledger sl
       LEFT JOIN ingredients i ON i.id = sl.ingredient_id
       INNER JOIN users u ON u.id = sl.performed_by
       WHERE ${whereSql}
       ORDER BY sl.created_at DESC, sl.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as {
    id: number;
    ingredient_id: number;
    entry_type: string;
    quantity_change: number;
    stock_before: number;
    stock_after: number;
    reference_type: string | null;
    reference_id: number | null;
    notes: string | null;
    created_at: string;
    ingredient_name: string;
    ingredient_unit: string;
    performed_by_name: string;
  }[];

  sendSuccess(res, {
    entries: rows.map((r) => ({
      id: r.id,
      ingredient_id: r.ingredient_id,
      ingredient_name: r.ingredient_name,
      ingredient_unit: r.ingredient_unit,
      entry_type: r.entry_type,
      quantity_change: r.quantity_change,
      stock_before: r.stock_before,
      stock_after: r.stock_after,
      reference_type: r.reference_type,
      reference_id: r.reference_id,
      notes: r.notes,
      created_at: r.created_at,
      performed_by_name: r.performed_by_name,
    })),
    total_count: total,
    total_pages: totalPages,
    page,
    limit,
    date_range: { from, to },
  });
});

router.get("/ingredients/:id/ledger", (req, res) => {
  if (!has(req, "ACCESS_STOCK") && !has(req, "CAN_ADD_STOCK")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid ingredient id.");
    return;
  }
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = 20;
  const offset = (page - 1) * limit;
  const sqlite = getSqlite();
  const branchIdNorm = String(branchId).replace(/\.0$/, "").trim();
  const countRow = sqlite
    .prepare(
      `SELECT COUNT(*) AS c FROM stock_ledger WHERE ingredient_id = ? AND (branch_id = ? OR branch_id = ?)`
    )
    .get(id, branchIdNorm, `${branchIdNorm}.0`) as { c: number };
  const total = countRow?.c ?? 0;
  const rows = sqlite
    .prepare(
      `SELECT sl.id, sl.entry_type, sl.quantity_change, sl.stock_before, sl.stock_after,
              sl.reference_type, sl.reference_id, sl.notes, sl.created_at,
              u.name AS performed_by_name
       FROM stock_ledger sl
       INNER JOIN users u ON u.id = sl.performed_by
       WHERE sl.ingredient_id = ? AND (sl.branch_id = ? OR sl.branch_id = ?)
       ORDER BY sl.created_at DESC, sl.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(id, branchIdNorm, `${branchIdNorm}.0`, limit, offset) as {
    id: number;
    entry_type: string;
    quantity_change: number;
    stock_before: number;
    stock_after: number;
    reference_type: string | null;
    reference_id: number | null;
    notes: string | null;
    created_at: string;
    performed_by_name: string;
  }[];

  sendSuccess(res, {
    entries: rows.map((r) => ({
      id: r.id,
      entry_type: r.entry_type,
      quantity_change: r.quantity_change,
      stock_before: r.stock_before,
      stock_after: r.stock_after,
      reference_type: r.reference_type,
      reference_id: r.reference_id,
      notes: r.notes,
      created_at: r.created_at,
      performed_by_name: r.performed_by_name,
    })),
    total_count: total,
    total_pages: Math.max(1, Math.ceil(total / limit)),
    page,
    limit,
  });
});

router.get("/ingredient-categories", (req, res) => {
  if (!canViewIngredients(req)) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  const db = getDb();
  const rows = db
    .select({
      id: ingredientCategories.id,
      name: ingredientCategories.name,
      sortOrder: ingredientCategories.sortOrder,
      supplierId: ingredientCategories.supplierId,
      supplierName: suppliers.name,
    })
    .from(ingredientCategories)
    .leftJoin(suppliers, eq(suppliers.id, ingredientCategories.supplierId))
    .orderBy(asc(ingredientCategories.sortOrder), asc(ingredientCategories.name))
    .all();
  sendSuccess(
    res,
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      sort_order: r.sortOrder,
      supplier_id: r.supplierId,
      supplier_name: r.supplierName,
    }))
  );
});

router.post("/ingredient-categories", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
  const sortOrder = body.sort_order != null ? Number(body.sort_order) : 0;
  const supplierId =
    body.supplier_id === null || body.supplier_id === "" || body.supplier_id === undefined
      ? null
      : Number(body.supplier_id);
  if (!name) {
    sendError(res, 400, "VALIDATION_ERROR", "Category name is required.");
    return;
  }
  if (!Number.isFinite(sortOrder)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid sort_order.");
    return;
  }
  if (supplierId !== null && (!Number.isInteger(supplierId) || supplierId <= 0)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid supplier.");
    return;
  }
  const db = getDb();
  if (supplierId !== null) {
    const supplier = db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, supplierId)).get();
    if (!supplier) {
      sendError(res, 400, "VALIDATION_ERROR", "Selected supplier was not found.");
      return;
    }
  }
  const taken = db
    .select({ id: ingredientCategories.id })
    .from(ingredientCategories)
    .where(eq(ingredientCategories.name, name))
    .get();
  if (taken) {
    sendError(res, 400, "DUPLICATE", "A category with this name already exists.");
    return;
  }
  try {
    const ins = db
      .insert(ingredientCategories)
      .values({ name, sortOrder: Math.trunc(sortOrder), supplierId })
      .returning()
      .get();
    if (!ins) {
      sendError(res, 500, "SERVER_ERROR", "Could not create category.");
      return;
    }
    sendSuccess(res, { id: ins.id, name: ins.name, sort_order: ins.sortOrder, supplier_id: ins.supplierId });
  } catch (e) {
    console.error("[stock/ingredient-categories POST]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not create category.");
  }
});

router.patch("/ingredient-categories/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid category id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const db = getDb();
  const prev = db.select().from(ingredientCategories).where(eq(ingredientCategories.id, id)).get();
  if (!prev) {
    sendError(res, 404, "NOT_FOUND", "Category not found.");
    return;
  }
  const patch: { name?: string; sortOrder?: number; supplierId?: number | null } = {};
  if (typeof body.name === "string") {
    const n = toDisplayName(body.name);
    if (!n) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid name.");
      return;
    }
    const taken = db
      .select({ id: ingredientCategories.id })
      .from(ingredientCategories)
      .where(eq(ingredientCategories.name, n))
      .get();
    if (taken && taken.id !== id) {
      sendError(res, 400, "DUPLICATE", "A category with this name already exists.");
      return;
    }
    patch.name = n;
  }
  if (body.sort_order !== undefined && body.sort_order !== null) {
    const so = Number(body.sort_order);
    if (!Number.isFinite(so)) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid sort_order.");
      return;
    }
    patch.sortOrder = Math.trunc(so);
  }
  if (body.supplier_id !== undefined) {
    if (body.supplier_id === null || body.supplier_id === "") {
      patch.supplierId = null;
    } else {
      const sid = Number(body.supplier_id);
      if (!Number.isInteger(sid) || sid <= 0) {
        sendError(res, 400, "VALIDATION_ERROR", "Invalid supplier.");
        return;
      }
      const supplier = db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, sid)).get();
      if (!supplier) {
        sendError(res, 400, "VALIDATION_ERROR", "Selected supplier was not found.");
        return;
      }
      patch.supplierId = sid;
    }
  }
  if (Object.keys(patch).length === 0) {
    sendSuccess(res, { id: prev.id, name: prev.name, sort_order: prev.sortOrder, supplier_id: prev.supplierId });
    return;
  }
  db.update(ingredientCategories).set(patch).where(eq(ingredientCategories.id, id)).run();
  const after = db.select().from(ingredientCategories).where(eq(ingredientCategories.id, id)).get();
  sendSuccess(res, { id: after!.id, name: after!.name, sort_order: after!.sortOrder, supplier_id: after!.supplierId });
});

router.get("/recipe-templates", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU") && !checkPermission(req, res, "ACCESS_STOCK")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  const db = getDb();
  const rows = db.select().from(recipeTemplates).orderBy(asc(recipeTemplates.name)).all();
  sendSuccess(res, rows.map((r) => ({ id: r.id, name: r.name, created_at: r.createdAt })));
});

router.get("/recipe-templates/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU") && !checkPermission(req, res, "ACCESS_STOCK")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid template id.");
    return;
  }
  const db = getDb();
  const t = db.select().from(recipeTemplates).where(eq(recipeTemplates.id, id)).get();
  if (!t) {
    sendError(res, 404, "NOT_FOUND", "Template not found.");
    return;
  }
  const lines = db
    .select({
      ingredientId: recipeTemplateLines.ingredientId,
      quantity: recipeTemplateLines.quantity,
      ingName: ingredients.name,
      ingUnit: ingredients.unit,
    })
    .from(recipeTemplateLines)
    .innerJoin(ingredients, eq(recipeTemplateLines.ingredientId, ingredients.id))
    .where(eq(recipeTemplateLines.templateId, id))
    .all();
  sendSuccess(res, {
    id: t.id,
    name: t.name,
    lines: lines.map((l) => ({
      ingredient_id: l.ingredientId,
      quantity: l.quantity,
      name: l.ingName,
      unit: l.ingUnit,
    })),
  });
});

router.post("/recipe-templates", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
  const linesRaw = body.lines;
  if (!name) {
    sendError(res, 400, "VALIDATION_ERROR", "Template name is required.");
    return;
  }
  if (!Array.isArray(linesRaw) || linesRaw.length === 0) {
    sendError(res, 400, "VALIDATION_ERROR", "At least one template line is required.");
    return;
  }
  type Ln = { ingredient_id: number; quantity: number };
  const lines: Ln[] = [];
  for (const e of linesRaw) {
    if (!e || typeof e !== "object") {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid line.");
      return;
    }
    const o = e as Record<string, unknown>;
    const ingId = Number(o.ingredient_id ?? o.ingredientId);
    const qty = typeof o.quantity === "number" ? o.quantity : Number.parseFloat(String(o.quantity));
    if (!Number.isInteger(ingId) || !Number.isFinite(qty) || qty < 0.01) {
      sendError(res, 400, "VALIDATION_ERROR", "Each line needs ingredient_id and quantity ≥ 0.01.");
      return;
    }
    lines.push({ ingredient_id: ingId, quantity: qty });
  }
  const db = getDb();
  const ingIds = [...new Set(lines.map((l) => l.ingredient_id))];
  const found = db
    .select({ id: ingredients.id })
    .from(ingredients)
    .where(and(inArray(ingredients.id, ingIds), eq(ingredients.isActive, 1)))
    .all();
  if (found.length !== ingIds.length) {
    sendError(res, 400, "INVALID_INGREDIENT", "One or more ingredients are invalid or inactive.");
    return;
  }
  const dupName = db.select({ id: recipeTemplates.id }).from(recipeTemplates).where(eq(recipeTemplates.name, name)).get();
  if (dupName) {
    sendError(res, 400, "DUPLICATE", "A template with this name already exists.");
    return;
  }
  try {
    let templateId = 0;
    db.transaction((tx) => {
      const ins = tx.insert(recipeTemplates).values({ name }).returning().get();
      if (!ins) {
        throw new Error("INSERT_FAILED");
      }
      templateId = ins.id;
      for (const ln of lines) {
        tx.insert(recipeTemplateLines)
          .values({ templateId: ins.id, ingredientId: ln.ingredient_id, quantity: ln.quantity })
          .run();
      }
    });
    sendSuccess(res, { id: templateId, name });
  } catch (e) {
    console.error("[stock/recipe-templates POST]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not create template.");
  }
});

router.delete("/recipe-templates/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid template id.");
    return;
  }
  const db = getDb();
  const prev = db.select().from(recipeTemplates).where(eq(recipeTemplates.id, id)).get();
  if (!prev) {
    sendError(res, 404, "NOT_FOUND", "Template not found.");
    return;
  }
  db.delete(recipeTemplates).where(eq(recipeTemplates.id, id)).run();
  sendSuccess(res, { ok: true });
});

router.post("/ingredients/apply-starter-packs", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const primary = typeof body.primary_cuisine === "string" ? body.primary_cuisine.trim() : "";
  const vegRaw = typeof body.veg_profile === "string" ? body.veg_profile.trim().toLowerCase() : "";
  const veg_profile =
    vegRaw === "pure_veg" || vegRaw === "non_veg" ? vegRaw : vegRaw === "mixed" ? "mixed" : null;
  if (!primary || !veg_profile) {
    sendError(res, 400, "VALIDATION_ERROR", "primary_cuisine and veg_profile (pure_veg | mixed | non_veg) are required.");
    return;
  }
  const secondary =
    typeof body.secondary_cuisine === "string" && body.secondary_cuisine.trim() !== ""
      ? body.secondary_cuisine.trim()
      : null;
  const concept_flags = Array.isArray(body.concept_flags)
    ? body.concept_flags.filter((x): x is string => typeof x === "string")
    : [];
  const include_universal = body.include_universal !== false;
  const persist_outlet = body.persist_outlet_profile === true;

  const packLines = buildStarterPackLines({
    primary_cuisine: primary,
    secondary_cuisine: secondary,
    veg_profile,
    concept_flags,
    include_universal,
  });

  const db = getDb();
  let inserted = 0;
  let skipped = 0;
  try {
    db.transaction((tx) => {
      const r = applyStarterPackLines(tx, packLines);
      inserted = r.inserted;
      skipped = r.skipped;
      if (persist_outlet) {
        const outlet = tx.select().from(outletConfig).limit(1).get();
        if (outlet) {
          const now = new Date().toISOString();
          const flagsStr = concept_flags.length > 0 ? concept_flags.join(",") : null;
          tx.update(outletConfig)
            .set({
              kitchenPrimaryCuisine: primary,
              kitchenSecondaryCuisine: secondary,
              kitchenVegProfile: veg_profile,
              kitchenConceptFlags: flagsStr,
              kitchenStarterPacksAppliedAt: now,
              updatedAt: now,
            })
            .where(eq(outletConfig.id, outlet.id))
            .run();
        }
      }
    });
  } catch (e) {
    console.error("[stock/apply-starter-packs]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not apply starter packs.");
    return;
  }

  insertAuditLog({
    userId,
    action: "STARTER_INGREDIENT_PACKS_APPLIED",
    entityType: "ingredient",
    entityId: null,
    oldValue: null,
    newValue: { inserted, skipped, primary_cuisine: primary, veg_profile },
  });

  sendSuccess(res, {
    inserted,
    skipped,
    total_suggested: packLines.length,
  });
});

router.get("/alerts", (req, res) => {
  if (!has(req, "ACCESS_STOCK") && !has(req, "CAN_ADD_STOCK")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  const db = getDb();
  const rows = db
    .select({
      id: ingredients.id,
      name: ingredients.name,
      unit: ingredients.unit,
      currentStock: ingredients.currentStock,
      lowStockThreshold: ingredients.lowStockThreshold,
    })
    .from(ingredients)
    .where(and(eq(ingredients.isActive, 1), lte(ingredients.currentStock, ingredients.lowStockThreshold)))
    .orderBy(asc(ingredients.name))
    .all();

  sendSuccess(
    res,
    rows.map((r) => ({
      ingredient_id: r.id,
      name: r.name,
      unit: r.unit,
      current_stock: r.currentStock,
      low_stock_threshold: r.lowStockThreshold,
    }))
  );
});

export const stockRouter = router;
