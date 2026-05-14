import type { Request, Router } from "express";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, getSqlite } from "../db";
import { items, modifiers, variants } from "../db/schema/menu";
import { ingredientCategories, ingredients, modifierIngredients, recipeIngredients } from "../db/schema/stock";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { emitMenuChanged } from "../lib/menu-events";
import { getPosMenuPayloadForRequest } from "../lib/pos-menu-cache";
import { checkPermission } from "../lib/permissions";

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const loadStockIngredientsList = (db: ReturnType<typeof getDb>) =>
  db
    .select({
      id: ingredients.id,
      name: ingredients.name,
      unit: ingredients.unit,
      categoryId: ingredients.categoryId,
      categoryName: ingredientCategories.name,
    })
    .from(ingredients)
    .leftJoin(ingredientCategories, eq(ingredients.categoryId, ingredientCategories.id))
    .where(eq(ingredients.isActive, 1))
    .orderBy(asc(ingredients.name))
    .all();

const loadInternalItemsList = (db: ReturnType<typeof getDb>) =>
  db
    .select({ id: items.id, name: items.name })
    .from(items)
    .where(and(eq(items.showInMenu, 0), eq(items.isActive, 1)))
    .orderBy(asc(items.name))
    .all();

export const registerMenuPosAndRecipeRoutes = (router: Router): void => {
  router.get("/pos-data", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_ORDERS")) {
      return;
    }
    const branchId = req.branch?.id;
    if (!branchId) {
      sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
      return;
    }
    const tableIdRaw = req.query.table_id;
    let tableId: number | null = null;
    if (typeof tableIdRaw === "string" && tableIdRaw.trim() !== "") {
      const n = Number.parseInt(tableIdRaw.trim(), 10);
      if (Number.isInteger(n) && n > 0) {
        tableId = n;
      }
    }
    const floorIdRaw = req.query.floor_id;
    let floorIdOverride: number | null = null;
    if (typeof floorIdRaw === "string" && floorIdRaw.trim() !== "") {
      const n = Number.parseInt(floorIdRaw.trim(), 10);
      if (Number.isInteger(n) && n > 0) {
        floorIdOverride = n;
      }
    }
    const payload = getPosMenuPayloadForRequest(branchId, tableId, floorIdOverride);
    sendSuccess(res, payload);
  });

  /** Stock + internal items for recipe UI before a variant exists (e.g. new menu item draft). */
  router.get("/recipe-picker-catalog", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_MENU")) {
      return;
    }
    const db = getDb();
    sendSuccess(res, {
      stock_ingredients: loadStockIngredientsList(db).map((r) => ({
        id: r.id,
        name: r.name,
        unit: r.unit,
        category_id: r.categoryId,
        category_name: r.categoryName,
      })),
      internal_items: loadInternalItemsList(db).map((r) => ({
        id: r.id,
        name: r.name,
        unit: "portion",
      })),
    });
  });

  router.post("/variants/:targetId/recipe/clone-from/:sourceId", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_MENU")) {
      return;
    }
    const targetId = Number.parseInt(req.params.targetId, 10);
    const sourceId = Number.parseInt(req.params.sourceId, 10);
    if (!Number.isInteger(targetId) || !Number.isInteger(sourceId)) {
      sendError(res, 400, "INVALID_ID", "Invalid variant id.");
      return;
    }
    if (targetId === sourceId) {
      sendError(res, 400, "INVALID_BODY", "Source and target variant must differ.");
      return;
    }
    const db = getDb();
    const targetVar = db.select().from(variants).where(eq(variants.id, targetId)).get();
    const sourceVar = db.select().from(variants).where(eq(variants.id, sourceId)).get();
    if (!targetVar || !sourceVar) {
      sendError(res, 404, "NOT_FOUND", "Variant not found.");
      return;
    }
    const srcLines = db
      .select({
        ingredientId: recipeIngredients.ingredientId,
        internalItemId: recipeIngredients.internalItemId,
        quantity: recipeIngredients.quantity,
      })
      .from(recipeIngredients)
      .where(eq(recipeIngredients.variantId, sourceId))
      .all();

    type Row = { ingredient_id: number | null; internal_item_id: number | null; quantity: number };
    const normalized: Row[] = srcLines.map((row) =>
      row.ingredientId != null
        ? { ingredient_id: row.ingredientId, internal_item_id: null, quantity: row.quantity }
        : { ingredient_id: null, internal_item_id: row.internalItemId!, quantity: row.quantity }
    );

    const ingIds = normalized.filter((r) => r.ingredient_id != null).map((r) => r.ingredient_id!);
    const itemIds = normalized.filter((r) => r.internal_item_id != null).map((r) => r.internal_item_id!);
    if (ingIds.length > 0) {
      const found = db
        .select({ id: ingredients.id })
        .from(ingredients)
        .where(and(inArray(ingredients.id, ingIds), eq(ingredients.isActive, 1)))
        .all();
      if (found.length !== new Set(ingIds).size) {
        sendError(res, 400, "INVALID_INGREDIENT", "Source recipe references an inactive or missing ingredient.");
        return;
      }
    }
    if (itemIds.length > 0) {
      const found = db
        .select({ id: items.id })
        .from(items)
        .where(and(inArray(items.id, itemIds), eq(items.showInMenu, 0), eq(items.isActive, 1)))
        .all();
      if (found.length !== new Set(itemIds).size) {
        sendError(res, 400, "INVALID_INTERNAL_ITEM", "Source recipe references an invalid internal item.");
        return;
      }
    }

    const sqlite = getSqlite();
    sqlite.transaction(() => {
      db.delete(recipeIngredients).where(eq(recipeIngredients.variantId, targetId)).run();
      for (const row of normalized) {
        db.insert(recipeIngredients).values({
          variantId: targetId,
          ingredientId: row.ingredient_id,
          internalItemId: row.internal_item_id,
          quantity: row.quantity,
        }).run();
      }
      db
        .update(variants)
        .set({ hasRecipe: normalized.length > 0 ? 1 : 0, updatedAt: sql`(datetime('now'))` })
        .where(eq(variants.id, targetId))
        .run();
    })();

    insertAuditLog({
      userId: getUserId(req),
      action: "VARIANT_RECIPE_UPDATED",
      entityType: "variant",
      entityId: targetId,
      oldValue: null,
      newValue: { cloned_from: sourceId, lines: normalized.length, variant_id: targetId },
    });
    emitMenuChanged("variant", targetId, "RECIPE_UPDATED");

    const linesOut = db
      .select({
        ingredientId: recipeIngredients.ingredientId,
        internalItemId: recipeIngredients.internalItemId,
        quantity: recipeIngredients.quantity,
        ingName: ingredients.name,
        ingUnit: ingredients.unit,
        itemName: items.name,
      })
      .from(recipeIngredients)
      .leftJoin(ingredients, eq(recipeIngredients.ingredientId, ingredients.id))
      .leftJoin(items, eq(recipeIngredients.internalItemId, items.id))
      .where(eq(recipeIngredients.variantId, targetId))
      .all();

    const recipe = linesOut.map((row) =>
      row.ingredientId != null
        ? {
            ingredient_id: row.ingredientId,
            internal_item_id: null as number | null,
            quantity: row.quantity,
            name: row.ingName ?? "",
            unit: row.ingUnit ?? "",
          }
        : {
            ingredient_id: null as number | null,
            internal_item_id: row.internalItemId,
            quantity: row.quantity,
            name: row.itemName ?? "",
            unit: "portion",
          }
    );

    sendSuccess(res, { variant_id: targetId, has_recipe: normalized.length > 0, recipe });
  });

  router.get("/variants/:id/recipe", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_MENU")) {
      return;
    }
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid variant id.");
      return;
    }
    const db = getDb();
    const v = db.select().from(variants).where(eq(variants.id, id)).get();
    if (!v) {
      sendError(res, 404, "NOT_FOUND", "Variant not found.");
      return;
    }
    const lines = db
      .select({
        ingredientId: recipeIngredients.ingredientId,
        internalItemId: recipeIngredients.internalItemId,
        quantity: recipeIngredients.quantity,
        ingName: ingredients.name,
        ingUnit: ingredients.unit,
        itemName: items.name,
      })
      .from(recipeIngredients)
      .leftJoin(ingredients, eq(recipeIngredients.ingredientId, ingredients.id))
      .leftJoin(items, eq(recipeIngredients.internalItemId, items.id))
      .where(eq(recipeIngredients.variantId, id))
      .all();

    const recipe = lines.map((row) => {
      if (row.ingredientId != null) {
        return {
          ingredient_id: row.ingredientId,
          internal_item_id: null as number | null,
          quantity: row.quantity,
          name: row.ingName ?? "",
          unit: row.ingUnit ?? "",
        };
      }
      return {
        ingredient_id: null as number | null,
        internal_item_id: row.internalItemId,
        quantity: row.quantity,
        name: row.itemName ?? "",
        unit: "portion",
      };
    });

    sendSuccess(res, {
      variant_id: id,
      item_id: v.itemId,
      recipe,
      stock_ingredients: loadStockIngredientsList(db).map((r) => ({
        id: r.id,
        name: r.name,
        unit: r.unit,
        category_id: r.categoryId,
        category_name: r.categoryName,
      })),
      internal_items: loadInternalItemsList(db).map((r) => ({
        id: r.id,
        name: r.name,
        unit: "portion",
      })),
    });
  });

  router.put("/variants/:id/recipe", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_MENU")) {
      return;
    }
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid variant id.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const entriesRaw = body.ingredients ?? body.recipe;
    if (!Array.isArray(entriesRaw)) {
      sendError(res, 400, "INVALID_BODY", "Expected ingredients: array of { ingredient_id | internal_item_id, quantity }.");
      return;
    }

    const db = getDb();
    const v = db.select().from(variants).where(eq(variants.id, id)).get();
    if (!v) {
      sendError(res, 404, "NOT_FOUND", "Variant not found.");
      return;
    }

    type Row = { ingredient_id: number | null; internal_item_id: number | null; quantity: number };
    const normalized: Row[] = [];
    for (const e of entriesRaw) {
      if (!e || typeof e !== "object") {
        sendError(res, 400, "INVALID_BODY", "Invalid recipe entry.");
        return;
      }
      const o = e as Record<string, unknown>;
      const ingId =
        o.ingredient_id !== undefined && o.ingredient_id !== null
          ? Number(o.ingredient_id)
          : o.ingredientId !== undefined && o.ingredientId !== null
            ? Number(o.ingredientId)
            : null;
      const intId =
        o.internal_item_id !== undefined && o.internal_item_id !== null
          ? Number(o.internal_item_id)
          : o.internalItemId !== undefined && o.internalItemId !== null
            ? Number(o.internalItemId)
            : null;
      const qty = typeof o.quantity === "number" ? o.quantity : Number.parseFloat(String(o.quantity));
      if ((ingId === null || !Number.isInteger(ingId)) && (intId === null || !Number.isInteger(intId))) {
        sendError(res, 400, "INVALID_BODY", "Each row needs ingredient_id or internal_item_id.");
        return;
      }
      if (ingId !== null && intId !== null) {
        sendError(res, 400, "INVALID_BODY", "Cannot set both ingredient_id and internal_item_id.");
        return;
      }
      if (!Number.isFinite(qty) || qty < 0.01) {
        sendError(res, 400, "INVALID_QUANTITY", "Each quantity must be at least 0.01.");
        return;
      }
      if (ingId !== null) {
        normalized.push({ ingredient_id: ingId, internal_item_id: null, quantity: qty });
      } else {
        normalized.push({ ingredient_id: null, internal_item_id: intId!, quantity: qty });
      }
    }

    const ingIds = normalized.filter((r) => r.ingredient_id != null).map((r) => r.ingredient_id!);
    const itemIds = normalized.filter((r) => r.internal_item_id != null).map((r) => r.internal_item_id!);
    if (ingIds.length > 0) {
      const found = db
        .select({ id: ingredients.id })
        .from(ingredients)
        .where(and(inArray(ingredients.id, ingIds), eq(ingredients.isActive, 1)))
        .all();
      if (found.length !== new Set(ingIds).size) {
        sendError(res, 400, "INVALID_INGREDIENT", "One or more ingredients are invalid or inactive.");
        return;
      }
    }
    if (itemIds.length > 0) {
      const found = db
        .select({ id: items.id })
        .from(items)
        .where(and(inArray(items.id, itemIds), eq(items.showInMenu, 0), eq(items.isActive, 1)))
        .all();
      if (found.length !== new Set(itemIds).size) {
        sendError(res, 400, "INVALID_INTERNAL_ITEM", "One or more internal items are invalid.");
        return;
      }
    }

    const sqlite = getSqlite();
    sqlite.transaction(() => {
      db.delete(recipeIngredients).where(eq(recipeIngredients.variantId, id)).run();
      for (const row of normalized) {
        db.insert(recipeIngredients).values({
          variantId: id,
          ingredientId: row.ingredient_id,
          internalItemId: row.internal_item_id,
          quantity: row.quantity,
        }).run();
      }
      db
        .update(variants)
        .set({ hasRecipe: normalized.length > 0 ? 1 : 0, updatedAt: sql`(datetime('now'))` })
        .where(eq(variants.id, id))
        .run();
    })();

    insertAuditLog({
      userId: getUserId(req),
      action: "VARIANT_RECIPE_UPDATED",
      entityType: "variant",
      entityId: id,
      oldValue: null,
      newValue: { lines: normalized.length, variant_id: id },
    });
    emitMenuChanged("variant", id, "RECIPE_UPDATED");

    const linesOut = db
      .select({
        ingredientId: recipeIngredients.ingredientId,
        internalItemId: recipeIngredients.internalItemId,
        quantity: recipeIngredients.quantity,
        ingName: ingredients.name,
        ingUnit: ingredients.unit,
        itemName: items.name,
      })
      .from(recipeIngredients)
      .leftJoin(ingredients, eq(recipeIngredients.ingredientId, ingredients.id))
      .leftJoin(items, eq(recipeIngredients.internalItemId, items.id))
      .where(eq(recipeIngredients.variantId, id))
      .all();

    const recipe = linesOut.map((row) =>
      row.ingredientId != null
        ? {
            ingredient_id: row.ingredientId,
            internal_item_id: null,
            quantity: row.quantity,
            name: row.ingName ?? "",
            unit: row.ingUnit ?? "",
          }
        : {
            ingredient_id: null,
            internal_item_id: row.internalItemId,
            quantity: row.quantity,
            name: row.itemName ?? "",
            unit: "portion",
          }
    );

    sendSuccess(res, { variant_id: id, has_recipe: normalized.length > 0, recipe });
  });

  router.get("/modifiers/:id/ingredients", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_MENU")) {
      return;
    }
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid modifier id.");
      return;
    }
    const db = getDb();
    const m = db.select().from(modifiers).where(eq(modifiers.id, id)).get();
    if (!m) {
      sendError(res, 404, "NOT_FOUND", "Modifier not found.");
      return;
    }
    const lines = db
      .select({
        ingredientId: modifierIngredients.ingredientId,
        internalItemId: modifierIngredients.internalItemId,
        quantity: modifierIngredients.quantity,
        ingName: ingredients.name,
        ingUnit: ingredients.unit,
        itemName: items.name,
      })
      .from(modifierIngredients)
      .leftJoin(ingredients, eq(modifierIngredients.ingredientId, ingredients.id))
      .leftJoin(items, eq(modifierIngredients.internalItemId, items.id))
      .where(eq(modifierIngredients.modifierId, id))
      .all();

    const mapping = lines.map((row) =>
      row.ingredientId != null
        ? {
            ingredient_id: row.ingredientId,
            internal_item_id: null as number | null,
            quantity: row.quantity,
            name: row.ingName ?? "",
            unit: row.ingUnit ?? "",
          }
        : {
            ingredient_id: null as number | null,
            internal_item_id: row.internalItemId,
            quantity: row.quantity,
            name: row.itemName ?? "",
            unit: "portion",
          }
    );

    sendSuccess(res, {
      modifier_id: id,
      ingredients: mapping,
      stock_ingredients: loadStockIngredientsList(db).map((r) => ({
        id: r.id,
        name: r.name,
        unit: r.unit,
        category_id: r.categoryId,
        category_name: r.categoryName,
      })),
      internal_items: loadInternalItemsList(db).map((r) => ({
        id: r.id,
        name: r.name,
        unit: "portion",
      })),
    });
  });

  router.put("/modifiers/:id/ingredients", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_MENU")) {
      return;
    }
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid modifier id.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const entriesRaw = body.ingredients;
    if (!Array.isArray(entriesRaw)) {
      sendError(res, 400, "INVALID_BODY", "Expected ingredients: array.");
      return;
    }

    const db = getDb();
    const m = db.select().from(modifiers).where(eq(modifiers.id, id)).get();
    if (!m) {
      sendError(res, 404, "NOT_FOUND", "Modifier not found.");
      return;
    }

    type Row = { ingredient_id: number | null; internal_item_id: number | null; quantity: number };
    const normalized: Row[] = [];
    for (const e of entriesRaw) {
      if (!e || typeof e !== "object") {
        sendError(res, 400, "INVALID_BODY", "Invalid entry.");
        return;
      }
      const o = e as Record<string, unknown>;
      const ingId =
        o.ingredient_id !== undefined && o.ingredient_id !== null
          ? Number(o.ingredient_id)
          : o.ingredientId !== undefined && o.ingredientId !== null
            ? Number(o.ingredientId)
            : null;
      const intId =
        o.internal_item_id !== undefined && o.internal_item_id !== null
          ? Number(o.internal_item_id)
          : o.internalItemId !== undefined && o.internalItemId !== null
            ? Number(o.internalItemId)
            : null;
      const qty = typeof o.quantity === "number" ? o.quantity : Number.parseFloat(String(o.quantity));
      if ((ingId === null || !Number.isInteger(ingId)) && (intId === null || !Number.isInteger(intId))) {
        sendError(res, 400, "INVALID_BODY", "Each row needs ingredient_id or internal_item_id.");
        return;
      }
      if (ingId !== null && intId !== null) {
        sendError(res, 400, "INVALID_BODY", "Cannot set both ids.");
        return;
      }
      if (!Number.isFinite(qty) || qty < 0.01) {
        sendError(res, 400, "INVALID_QUANTITY", "Each quantity must be at least 0.01.");
        return;
      }
      if (ingId !== null) {
        normalized.push({ ingredient_id: ingId, internal_item_id: null, quantity: qty });
      } else {
        normalized.push({ ingredient_id: null, internal_item_id: intId!, quantity: qty });
      }
    }

    const ingIds = normalized.filter((r) => r.ingredient_id != null).map((r) => r.ingredient_id!);
    const itemIds = normalized.filter((r) => r.internal_item_id != null).map((r) => r.internal_item_id!);
    if (ingIds.length > 0) {
      const found = db
        .select({ id: ingredients.id })
        .from(ingredients)
        .where(and(inArray(ingredients.id, ingIds), eq(ingredients.isActive, 1)))
        .all();
      if (found.length !== new Set(ingIds).size) {
        sendError(res, 400, "INVALID_INGREDIENT", "One or more ingredients are invalid.");
        return;
      }
    }
    if (itemIds.length > 0) {
      const found = db
        .select({ id: items.id })
        .from(items)
        .where(and(inArray(items.id, itemIds), eq(items.showInMenu, 0), eq(items.isActive, 1)))
        .all();
      if (found.length !== new Set(itemIds).size) {
        sendError(res, 400, "INVALID_INTERNAL_ITEM", "One or more internal items are invalid.");
        return;
      }
    }

    const sqlite = getSqlite();
    sqlite.transaction(() => {
      db.delete(modifierIngredients).where(eq(modifierIngredients.modifierId, id)).run();
      for (const row of normalized) {
        db.insert(modifierIngredients).values({
          modifierId: id,
          ingredientId: row.ingredient_id,
          internalItemId: row.internal_item_id,
          quantity: row.quantity,
        }).run();
      }
    })();

    insertAuditLog({
      userId: getUserId(req),
      action: "MODIFIER_INGREDIENTS_UPDATED",
      entityType: "modifier",
      entityId: id,
      oldValue: null,
      newValue: { lines: normalized.length, modifier_id: id },
    });
    emitMenuChanged("modifier", id, "INGREDIENTS_UPDATED");

    const linesOut = db
      .select({
        ingredientId: modifierIngredients.ingredientId,
        internalItemId: modifierIngredients.internalItemId,
        quantity: modifierIngredients.quantity,
        ingName: ingredients.name,
        ingUnit: ingredients.unit,
        itemName: items.name,
      })
      .from(modifierIngredients)
      .leftJoin(ingredients, eq(modifierIngredients.ingredientId, ingredients.id))
      .leftJoin(items, eq(modifierIngredients.internalItemId, items.id))
      .where(eq(modifierIngredients.modifierId, id))
      .all();

    const ingredientsOut = linesOut.map((row) =>
      row.ingredientId != null
        ? {
            ingredient_id: row.ingredientId,
            internal_item_id: null,
            quantity: row.quantity,
            name: row.ingName ?? "",
            unit: row.ingUnit ?? "",
          }
        : {
            ingredient_id: null,
            internal_item_id: row.internalItemId,
            quantity: row.quantity,
            name: row.itemName ?? "",
            unit: "portion",
          }
    );

    sendSuccess(res, { modifier_id: id, ingredients: ingredientsOut });
  });
};
