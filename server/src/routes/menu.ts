import { Router } from "express";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb, getSqlite } from "../db";
import { kitchens, stationGroups } from "../db/schema/kitchens";
import { categories, items, modifiers, variants } from "../db/schema/menu";
import { orderItemModifiers, orderItems } from "../db/schema/orders";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { toDisplayName } from "../lib/display-name";
import { emitMenuChanged } from "../lib/menu-events";
import { emitKitchenUpdated } from "../lib/order-events";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { registerMenuPosAndRecipeRoutes } from "./menu-pos-and-recipes";

const router = Router();
registerMenuPosAndRecipeRoutes(router);

const getUserId = (req: { auth?: { sub?: string } }): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const requireBranchId = (req: { branch?: { id?: string } | null }, res: Parameters<typeof sendError>[0]): string | null => {
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return branchId;
};

const categoryNameTaken = (db: ReturnType<typeof getDb>, branchId: string, name: string, excludeId?: number): boolean => {
  const n = name.trim().toLowerCase();
  const rows = db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.branchId, branchId))
    .all();
  return rows.some((r) => r.name.trim().toLowerCase() === n && (excludeId === undefined || r.id !== excludeId));
};

const countItemsInCategory = (db: ReturnType<typeof getDb>, branchId: string, categoryId: number, activeOnly: boolean): number => {
  const cond = activeOnly
    ? and(eq(items.branchId, branchId), eq(items.categoryId, categoryId), eq(items.isActive, 1))
    : and(eq(items.branchId, branchId), eq(items.categoryId, categoryId));
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(items)
    .where(cond)
    .get();
  return Number(row?.c ?? 0);
};

const itemHasOrderReferences = (db: ReturnType<typeof getDb>, itemId: number): boolean => {
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(orderItems)
    .innerJoin(variants, eq(orderItems.variantId, variants.id))
    .where(eq(variants.itemId, itemId))
    .get();
  return Number(row?.c ?? 0) > 0;
};

const variantHasOrderReferences = (db: ReturnType<typeof getDb>, variantId: number): boolean => {
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(orderItems)
    .where(eq(orderItems.variantId, variantId))
    .get();
  return Number(row?.c ?? 0) > 0;
};

const modifierHasOrderReferences = (db: ReturnType<typeof getDb>, modifierId: number): boolean => {
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(orderItemModifiers)
    .where(eq(orderItemModifiers.modifierId, modifierId))
    .get();
  return Number(row?.c ?? 0) > 0;
};

type IncompleteReason = "NO_VARIANTS" | "NO_ACTIVE_VARIANTS" | null;

const computeIncomplete = (
  variantRows: { isActive: number }[]
): { incomplete: boolean; incompleteReason: IncompleteReason } => {
  if (variantRows.length === 0) {
    return { incomplete: true, incompleteReason: "NO_VARIANTS" };
  }
  const anyActive = variantRows.some((v) => v.isActive === 1);
  if (!anyActive) {
    return { incomplete: true, incompleteReason: "NO_ACTIVE_VARIANTS" };
  }
  return { incomplete: false, incompleteReason: null };
};

const mapCategoryRow = (db: ReturnType<typeof getDb>, branchId: string, row: typeof categories.$inferSelect) => ({
  id: row.id,
  name: row.name,
  sortOrder: row.sortOrder,
  isActive: Boolean(row.isActive),
  itemCount: countItemsInCategory(db, branchId, row.id, true),
  /** All items (active + inactive); used for empty-category delete rule. */
  totalItemCount: countItemsInCategory(db, branchId, row.id, false),
});

const mapVariantRow = (v: typeof variants.$inferSelect) => ({
  id: v.id,
  itemId: v.itemId,
  name: v.name,
  price: v.price,
  isActive: Boolean(v.isActive),
  sortOrder: v.sortOrder,
  hasRecipe: Boolean(v.hasRecipe),
});

const mapModifierRow = (m: typeof modifiers.$inferSelect) => ({
  id: m.id,
  itemId: m.itemId,
  name: m.name,
  price: m.price,
  isActive: Boolean(m.isActive),
});

// --- Categories ---

router.get("/categories", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const db = getDb();
  const rows = db
    .select()
    .from(categories)
    .where(eq(categories.branchId, branchId))
    .orderBy(asc(categories.sortOrder), asc(categories.id))
    .all();
  sendSuccess(
    res,
    rows.map((r) => mapCategoryRow(db, branchId, r))
  );
});

router.put("/categories/reorder", (req, res) => {
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const idsRaw = body.ids;
  if (!Array.isArray(idsRaw) || idsRaw.some((x) => typeof x !== "number" && typeof x !== "string")) {
    sendError(res, 400, "INVALID_BODY", "Expected ids: number[].");
    return;
  }
  const ids = idsRaw.map((x) => Number(x)).filter((n) => Number.isInteger(n));
  const db = getDb();
  const allCats = db.select({ id: categories.id }).from(categories).where(eq(categories.branchId, branchId)).all();
  const allIds = new Set(allCats.map((c) => c.id));
  if (ids.length !== allIds.size || !ids.every((id) => allIds.has(id))) {
    sendError(res, 400, "INVALID_ORDER", "ids must be a permutation of all category ids.");
    return;
  }
  const oldOrder = db
    .select({ id: categories.id, sortOrder: categories.sortOrder })
    .from(categories)
    .where(eq(categories.branchId, branchId))
    .orderBy(asc(categories.sortOrder))
    .all();
  const sqlite = getSqlite();
  sqlite.transaction(() => {
    ids.forEach((id, index) => {
      db
        .update(categories)
        .set({ sortOrder: index, updatedAt: sql`(datetime('now'))` })
        .where(and(eq(categories.id, id), eq(categories.branchId, branchId)))
        .run();
    });
  })();
  const userId = getUserId(req);
  insertAuditLog({
    userId,
    action: "CATEGORY_UPDATED",
    entityType: "category",
    entityId: null,
    oldValue: { reorder: true, order: oldOrder.map((o) => o.id) },
    newValue: { reorder: true, order: ids },
  });
  for (const id of ids) {
    emitMenuChanged("category", id, "UPDATED");
  }
  const rows = db
    .select()
    .from(categories)
    .where(eq(categories.branchId, branchId))
    .orderBy(asc(categories.sortOrder), asc(categories.id))
    .all();
  sendSuccess(
    res,
    rows.map((r) => mapCategoryRow(db, branchId, r))
  );
});

router.post("/categories", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const nameRaw = typeof req.body?.name === "string" ? toDisplayName(req.body.name) : "";
  if (!nameRaw) {
    sendError(res, 400, "INVALID_NAME", "Category name is required.");
    return;
  }
  const db = getDb();
  if (categoryNameTaken(db, branchId, nameRaw)) {
    sendError(res, 400, "DUPLICATE_NAME", "A category with this name already exists.");
    return;
  }
  const maxRow = db
    .select({ m: sql<number | null>`max(${categories.sortOrder})` })
    .from(categories)
    .where(eq(categories.branchId, branchId))
    .get();
  const nextSort = Number(maxRow?.m ?? -1) + 1;
  const ins = db
    .insert(categories)
    .values({ branchId, name: nameRaw, sortOrder: nextSort, isActive: 1 })
    .run();
  const id = Number(ins.lastInsertRowid);
  const created = db.select().from(categories).where(eq(categories.id, id)).get();
  if (!created) {
    sendError(res, 500, "CREATE_FAILED", "Could not create category.");
    return;
  }
  insertAuditLog({
    userId: getUserId(req),
    action: "CATEGORY_CREATED",
    entityType: "category",
    entityId: id,
    oldValue: null,
    newValue: { name: created.name, sortOrder: created.sortOrder, isActive: Boolean(created.isActive) },
  });
  emitMenuChanged("category", id, "CREATED");
  sendSuccess(res, mapCategoryRow(db, branchId, created));
});

router.put("/categories/:id", (req, res) => {
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid category id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const db = getDb();
  const current = db.select().from(categories).where(and(eq(categories.id, id), eq(categories.branchId, branchId))).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Category not found.");
    return;
  }
  const updates: Partial<Pick<typeof categories.$inferInsert, "name" | "isActive">> = {};
  let nameIn: string | undefined;
  if (typeof body.name === "string") {
    nameIn = toDisplayName(body.name);
    if (!nameIn) {
      sendError(res, 400, "INVALID_NAME", "Category name cannot be empty.");
      return;
    }
    if (categoryNameTaken(db, branchId, nameIn, id)) {
      sendError(res, 400, "DUPLICATE_NAME", "A category with this name already exists.");
      return;
    }
    if (nameIn !== current.name) {
      updates.name = nameIn;
    } else {
      nameIn = undefined;
    }
  }
  let activeIn: boolean | undefined;
  if (body.is_active !== undefined && body.is_active !== null) {
    const want = Boolean(body.is_active);
    const was = current.isActive === 1;
    if (want !== was) {
      activeIn = want;
      updates.isActive = want ? 1 : 0;
    }
  }
  if (Object.keys(updates).length === 0) {
    sendError(res, 400, "NO_CHANGES", "No valid fields to update.");
    return;
  }
  db
    .update(categories)
    .set({ ...updates, updatedAt: sql`(datetime('now'))` })
    .where(and(eq(categories.id, id), eq(categories.branchId, branchId)))
    .run();
  const updated = db.select().from(categories).where(and(eq(categories.id, id), eq(categories.branchId, branchId))).get();
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not update category.");
    return;
  }
  const userId = getUserId(req);
  if (nameIn !== undefined && nameIn !== current.name) {
    insertAuditLog({
      userId,
      action: "CATEGORY_UPDATED",
      entityType: "category",
      entityId: id,
      oldValue: { name: current.name },
      newValue: { name: updated.name },
    });
  }
  if (activeIn !== undefined) {
    const was = current.isActive === 1;
    if (activeIn !== was) {
      insertAuditLog({
        userId,
        action: activeIn ? "CATEGORY_ENABLED" : "CATEGORY_DISABLED",
        entityType: "category",
        entityId: id,
        oldValue: { isActive: was },
        newValue: { isActive: activeIn },
      });
      emitMenuChanged("category", id, activeIn ? "ENABLED" : "DISABLED");
    }
  }
  if (nameIn !== undefined && nameIn !== current.name) {
    emitMenuChanged("category", id, "UPDATED");
  }
  sendSuccess(res, mapCategoryRow(db, branchId, updated));
});

router.delete("/categories/:id", (req, res) => {
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid category id.");
    return;
  }
  const db = getDb();
  const current = db.select().from(categories).where(and(eq(categories.id, id), eq(categories.branchId, branchId))).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Category not found.");
    return;
  }
  const totalItems = countItemsInCategory(db, branchId, id, false);
  if (totalItems > 0) {
    sendError(res, 409, "CATEGORY_NOT_EMPTY", "Cannot delete a category that still has items.");
    return;
  }
  db.delete(categories).where(and(eq(categories.id, id), eq(categories.branchId, branchId))).run();
  insertAuditLog({
    userId: getUserId(req),
    action: "CATEGORY_DELETED",
    entityType: "category",
    entityId: id,
    oldValue: { name: current.name, sortOrder: current.sortOrder },
    newValue: null,
  });
  emitMenuChanged("category", id, "DELETED");
  sendSuccess(res, { deleted: true });
});

// --- Items (bulk routes before /:id) ---

router.put("/items/bulk-toggle", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const idsRaw = body.item_ids;
  const active = body.active;
  if (!Array.isArray(idsRaw) || idsRaw.length === 0) {
    sendError(res, 400, "INVALID_BODY", "item_ids must be a non-empty array.");
    return;
  }
  if (typeof active !== "boolean") {
    sendError(res, 400, "INVALID_BODY", "active must be a boolean.");
    return;
  }
  const itemIds = [...new Set(idsRaw.map((x) => Number(x)).filter((n) => Number.isInteger(n)))];
  if (itemIds.length === 0) {
    sendError(res, 400, "INVALID_BODY", "No valid item ids.");
    return;
  }
  const db = getDb();
  const sqlite = getSqlite();
  sqlite.transaction(() => {
    for (const iid of itemIds) {
      db.update(items).set({ isActive: active ? 1 : 0, updatedAt: sql`(datetime('now'))` }).where(eq(items.id, iid)).run();
    }
  })();
  insertAuditLog({
    userId: getUserId(req),
    action: "BULK_AVAILABILITY_TOGGLE",
    entityType: "item",
    entityId: null,
    oldValue: null,
    newValue: { item_ids: itemIds, active, count: itemIds.length },
  });
  const changeType = active ? "ENABLED" : "DISABLED";
  for (const iid of itemIds) {
    emitMenuChanged("item", iid, changeType);
  }
  sendSuccess(res, { updated: itemIds.length });
});

router.put("/items/bulk-price", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const idsRaw = body.item_ids;
  const type = typeof body.type === "string" ? body.type.trim() : "";
  const valueRaw = body.value;
  const value = typeof valueRaw === "number" ? valueRaw : typeof valueRaw === "string" ? Number.parseFloat(valueRaw) : NaN;
  if (!Array.isArray(idsRaw) || idsRaw.length === 0) {
    sendError(res, 400, "INVALID_BODY", "item_ids must be a non-empty array.");
    return;
  }
  const allowed = ["PERCENTAGE_INCREASE", "PERCENTAGE_DECREASE", "FLAT_INCREASE"] as const;
  if (!allowed.includes(type as (typeof allowed)[number])) {
    sendError(res, 400, "INVALID_TYPE", "type must be PERCENTAGE_INCREASE, PERCENTAGE_DECREASE, or FLAT_INCREASE.");
    return;
  }
  if (!Number.isFinite(value) || value <= 0) {
    sendError(res, 400, "INVALID_VALUE", "value must be a positive number.");
    return;
  }
  const itemIds = [...new Set(idsRaw.map((x) => Number(x)).filter((n) => Number.isInteger(n)))];
  const db = getDb();
  const variantRows = db
    .select()
    .from(variants)
    .where(inArray(variants.itemId, itemIds))
    .all();
  if (variantRows.length === 0) {
    sendError(res, 400, "NO_VARIANTS", "No variants found for the selected items.");
    return;
  }
  const computeNew = (old: number): number => {
    if (type === "PERCENTAGE_INCREASE") {
      return Math.max(1, Math.round(old * (1 + value / 100)));
    }
    if (type === "PERCENTAGE_DECREASE") {
      const n = Math.round(old * (1 - value / 100));
      return Math.max(1, n);
    }
    return Math.max(1, Math.round(old + value));
  };
  for (const v of variantRows) {
    const np = computeNew(v.price);
    if (np <= 0) {
      sendError(res, 400, "PRICE_INVALID", "Update would produce invalid prices.");
      return;
    }
  }
  const userId = getUserId(req);
  const sqlite = getSqlite();
  sqlite.transaction(() => {
    for (const v of variantRows) {
      const newPrice = computeNew(v.price);
      if (newPrice !== v.price) {
        db
          .update(variants)
          .set({ price: newPrice, updatedAt: sql`(datetime('now'))` })
          .where(eq(variants.id, v.id))
          .run();
      }
    }
  })();
  for (const v of variantRows) {
    const newPrice = computeNew(v.price);
    if (newPrice !== v.price) {
      insertAuditLog({
        userId,
        action: "VARIANT_PRICE_CHANGED",
        entityType: "variant",
        entityId: v.id,
        oldValue: { price: v.price },
        newValue: { price: newPrice },
      });
    }
  }
  insertAuditLog({
    userId,
    action: "BULK_PRICE_UPDATE",
    entityType: "variant",
    entityId: null,
    oldValue: null,
    newValue: { type, value, item_ids: itemIds, variants_updated: variantRows.length },
  });
  const affectedItems = new Set(variantRows.map((v) => v.itemId));
  for (const iid of affectedItems) {
    emitMenuChanged("item", iid, "UPDATED");
  }
  sendSuccess(res, { variantsUpdated: variantRows.length });
});

/**
 * Sprint 28 — bulk kitchen assignment. Sets a single kitchen_id on every supplied
 * item in the active branch. Skips items already pointing at the target kitchen
 * so we can audit the actual count of changes. Validated against the active
 * branch context so cross-branch leakage is impossible.
 */
router.put("/items/bulk-kitchen", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const idsRaw = body.item_ids;
  const kitchenIdRaw = body.kitchen_id;
  const groupIdRaw = body.station_group_id;
  const hasKitchen = kitchenIdRaw !== undefined && kitchenIdRaw !== null;
  const hasGroup = groupIdRaw !== undefined && groupIdRaw !== null;
  if (hasKitchen === hasGroup) {
    sendError(res, 400, "INVALID_BODY", "Provide exactly one of kitchen_id or station_group_id.");
    return;
  }
  if (!Array.isArray(idsRaw) || idsRaw.length === 0) {
    sendError(res, 400, "INVALID_BODY", "item_ids must be a non-empty array.");
    return;
  }
  const itemIds = [
    ...new Set(idsRaw.map((x) => Number(x)).filter((n) => Number.isInteger(n))),
  ];
  if (itemIds.length === 0) {
    sendError(res, 400, "INVALID_BODY", "No valid item ids.");
    return;
  }
  const db = getDb();
  let kitchenIdNum: number | null = null;
  let stationGroupIdNum: number | null = null;
  if (hasKitchen) {
    kitchenIdNum =
      typeof kitchenIdRaw === "number" ? kitchenIdRaw : Number.parseInt(String(kitchenIdRaw ?? ""), 10);
    if (!Number.isInteger(kitchenIdNum)) {
      sendError(res, 400, "INVALID_BODY", "kitchen_id must be an integer.");
      return;
    }
    const kitchen = db
      .select({ id: kitchens.id, isActive: kitchens.isActive })
      .from(kitchens)
      .where(and(eq(kitchens.id, kitchenIdNum), eq(kitchens.branchId, branchId)))
      .get();
    if (!kitchen) {
      sendError(res, 400, "INVALID_KITCHEN", "Selected kitchen does not exist for this branch.");
      return;
    }
    if (kitchen.isActive !== 1) {
      sendError(res, 400, "KITCHEN_INACTIVE", "Selected kitchen is inactive.");
      return;
    }
  } else {
    stationGroupIdNum =
      typeof groupIdRaw === "number" ? groupIdRaw : Number.parseInt(String(groupIdRaw ?? ""), 10);
    if (!Number.isInteger(stationGroupIdNum)) {
      sendError(res, 400, "INVALID_BODY", "station_group_id must be an integer.");
      return;
    }
    const grp = db
      .select({ id: stationGroups.id })
      .from(stationGroups)
      .where(
        and(eq(stationGroups.id, stationGroupIdNum), eq(stationGroups.branchId, branchId), eq(stationGroups.isActive, 1))
      )
      .get();
    if (!grp) {
      sendError(res, 400, "INVALID_STATION_GROUP", "Selected station group does not exist for this branch.");
      return;
    }
  }
  const before = db
    .select({ id: items.id, kitchenId: items.kitchenId, stationGroupId: items.stationGroupId })
    .from(items)
    .where(and(eq(items.branchId, branchId), inArray(items.id, itemIds)))
    .all();
  if (before.length !== itemIds.length) {
    sendError(res, 400, "INVALID_BODY", "One or more items do not belong to this branch.");
    return;
  }
  const toChange = before
    .filter((r) =>
      kitchenIdNum != null
        ? (r.kitchenId ?? null) !== kitchenIdNum || (r.stationGroupId ?? null) !== null
        : (r.stationGroupId ?? null) !== stationGroupIdNum || (r.kitchenId ?? null) !== null
    )
    .map((r) => r.id);

  const sqlite = getSqlite();
  sqlite.transaction(() => {
    if (toChange.length > 0) {
      if (kitchenIdNum != null) {
        db.update(items)
          .set({ kitchenId: kitchenIdNum, stationGroupId: null, updatedAt: sql`(datetime('now'))` })
          .where(and(eq(items.branchId, branchId), inArray(items.id, toChange)))
          .run();
      } else if (stationGroupIdNum != null) {
        db.update(items)
          .set({ stationGroupId: stationGroupIdNum, kitchenId: null, updatedAt: sql`(datetime('now'))` })
          .where(and(eq(items.branchId, branchId), inArray(items.id, toChange)))
          .run();
      }
    }
  })();

  insertAuditLog({
    userId: getUserId(req),
    branchId,
    action: "BULK_KITCHEN_ASSIGNED",
    entityType: "item",
    entityId: null,
    oldValue: null,
    newValue: {
      kitchen_id: kitchenIdNum,
      station_group_id: stationGroupIdNum,
      item_ids: itemIds,
      changed_count: toChange.length,
    },
  });
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", {
    branch_id: branchId,
    kitchen_id: kitchenIdNum,
    station_group_id: stationGroupIdNum,
    bulk_item_count: toChange.length,
  });
  emitKitchenUpdated({ branch_id: branchId, kitchen_id: kitchenIdNum ?? undefined });
  for (const iid of toChange) {
    emitMenuChanged("item", iid, "UPDATED");
  }

  sendSuccess(res, { updated_count: toChange.length });
});

router.get("/items", (req, res) => {
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const catRaw = req.query.category_id;
  const categoryId = typeof catRaw === "string" ? Number.parseInt(catRaw, 10) : Number.NaN;
  if (!Number.isInteger(categoryId)) {
    sendError(res, 400, "INVALID_CATEGORY", "category_id query parameter is required.");
    return;
  }
  const activeOnly =
    req.query.active_only === "true" || req.query.active_only === "1";
  const db = getDb();
  const cat = db.select().from(categories).where(and(eq(categories.id, categoryId), eq(categories.branchId, branchId))).get();
  if (!cat) {
    sendError(res, 404, "NOT_FOUND", "Category not found.");
    return;
  }
  const itemRows = db
    .select()
    .from(items)
    .where(and(eq(items.categoryId, categoryId), eq(items.branchId, branchId)))
    .orderBy(asc(items.sortOrder), asc(items.id))
    .all();
  const filtered = activeOnly ? itemRows.filter((i) => i.isActive === 1) : itemRows;
  const payload = filtered.map((itemRow) => {
    const vRows = db
      .select()
      .from(variants)
      .where(and(eq(variants.itemId, itemRow.id), eq(variants.branchId, branchId)))
      .orderBy(asc(variants.sortOrder), asc(variants.id))
      .all();
    const mRows = db
      .select()
      .from(modifiers)
      .where(and(eq(modifiers.itemId, itemRow.id), eq(modifiers.branchId, branchId)))
      .orderBy(asc(modifiers.id))
      .all();
    const { incomplete, incompleteReason } = computeIncomplete(vRows);
    return {
      id: itemRow.id,
      categoryId: itemRow.categoryId,
      name: itemRow.name,
      isTaxable: Boolean(itemRow.isTaxable),
      showInMenu: Boolean(itemRow.showInMenu),
      isActive: Boolean(itemRow.isActive),
      sortOrder: itemRow.sortOrder,
      kitchenId: itemRow.kitchenId ?? null,
      stationGroupId: itemRow.stationGroupId ?? null,
      incomplete,
      incompleteReason,
      variants: vRows.map(mapVariantRow),
      modifiers: mRows.map(mapModifierRow),
    };
  });
  sendSuccess(res, payload);
});

router.post("/items", (req, res) => {
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const categoryId = typeof body.category_id === "number" ? body.category_id : Number.parseInt(String(body.category_id), 10);
  const nameRaw = typeof body.name === "string" ? toDisplayName(body.name) : "";
  const priceRaw = body.price;
  const pricePaise =
    typeof priceRaw === "number" ? Math.trunc(priceRaw) : typeof priceRaw === "string" ? Number.parseInt(priceRaw, 10) : NaN;
  const defaultVariantNameRaw =
    typeof body.default_variant_name === "string" && body.default_variant_name.trim() !== ""
      ? toDisplayName(body.default_variant_name)
      : "Regular";
  const isTaxableRaw = body.is_taxable;
  const isTaxable =
    isTaxableRaw === false || isTaxableRaw === 0 || isTaxableRaw === "false" || isTaxableRaw === "0" ? 0 : 1;

  if (!Number.isInteger(categoryId)) {
    sendError(res, 400, "INVALID_CATEGORY", "category_id is required.");
    return;
  }
  if (!nameRaw) {
    sendError(res, 400, "INVALID_NAME", "Item name is required.");
    return;
  }
  if (!Number.isInteger(pricePaise) || pricePaise <= 0) {
    sendError(res, 400, "INVALID_PRICE", "price is required and must be a positive integer (amount in paise).");
    return;
  }
  const db = getDb();
  const cat = db.select().from(categories).where(and(eq(categories.id, categoryId), eq(categories.branchId, branchId))).get();
  if (!cat) {
    sendError(res, 404, "NOT_FOUND", "Category not found.");
    return;
  }
  const maxSort =
    db
      .select({ m: sql<number | null>`max(${items.sortOrder})` })
      .from(items)
      .where(and(eq(items.categoryId, categoryId), eq(items.branchId, branchId)))
      .get()?.m ?? -1;

  const userId = getUserId(req);
  let itemId: number;
  let variantId: number;

  try {
    const sqlite = getSqlite();
    sqlite.transaction(() => {
      const insItem = db
        .insert(items)
        .values({
          branchId,
          categoryId,
          name: nameRaw,
          isTaxable,
          showInMenu: 1,
          isActive: 1,
          sortOrder: Number(maxSort) + 1,
        })
        .run();
      itemId = Number(insItem.lastInsertRowid);
      const insVar = db
        .insert(variants)
        .values({
          branchId,
          itemId,
          name: defaultVariantNameRaw,
          price: pricePaise,
          isActive: 1,
          sortOrder: 0,
          hasRecipe: 0,
        })
        .run();
      variantId = Number(insVar.lastInsertRowid);
    })();
  } catch {
    sendError(res, 500, "CREATE_FAILED", "Could not create item.");
    return;
  }

  const created = db.select().from(items).where(eq(items.id, itemId!)).get();
  const createdVar = db.select().from(variants).where(eq(variants.id, variantId!)).get();
  if (!created || !createdVar) {
    sendError(res, 500, "CREATE_FAILED", "Could not load created item.");
    return;
  }

  insertAuditLog({
    userId,
    action: "ITEM_CREATED",
    entityType: "item",
    entityId: itemId!,
    oldValue: null,
    newValue: {
      name: created.name,
      categoryId: created.categoryId,
      isTaxable: Boolean(created.isTaxable),
      showInMenu: true,
      isActive: true,
      defaultVariant: defaultVariantNameRaw,
      defaultPricePaise: pricePaise,
    },
  });
  insertAuditLog({
    userId,
    action: "VARIANT_CREATED",
    entityType: "variant",
    entityId: variantId!,
    oldValue: null,
    newValue: { itemId: itemId!, name: createdVar.name, price: createdVar.price, isActive: true },
  });
  emitMenuChanged("variant", variantId!, "CREATED");
  emitMenuChanged("item", itemId!, "CREATED");

  const vRows = db
    .select()
    .from(variants)
    .where(and(eq(variants.itemId, itemId!), eq(variants.branchId, branchId)))
    .orderBy(asc(variants.sortOrder))
    .all();
  const mRows = db
    .select()
    .from(modifiers)
    .where(and(eq(modifiers.itemId, itemId!), eq(modifiers.branchId, branchId)))
    .orderBy(asc(modifiers.id))
    .all();
  const { incomplete, incompleteReason } = computeIncomplete(vRows);
  sendSuccess(res, {
    id: created.id,
    categoryId: created.categoryId,
    name: created.name,
    isTaxable: Boolean(created.isTaxable),
    showInMenu: Boolean(created.showInMenu),
    isActive: Boolean(created.isActive),
    sortOrder: created.sortOrder,
    kitchenId: created.kitchenId ?? null,
    incomplete,
    incompleteReason,
    variants: vRows.map(mapVariantRow),
    modifiers: mRows.map(mapModifierRow),
  });
});

router.put("/items/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid item id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const db = getDb();
  const current = db.select().from(items).where(eq(items.id, id)).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Item not found.");
    return;
  }
  const updates: Partial<
    Pick<typeof items.$inferInsert, "name" | "isTaxable" | "showInMenu" | "isActive" | "sortOrder" | "kitchenId" | "stationGroupId">
  > = {};
  if (typeof body.name === "string") {
    const n = toDisplayName(body.name);
    if (!n) {
      sendError(res, 400, "INVALID_NAME", "Item name cannot be empty.");
      return;
    }
    updates.name = n;
  }
  if (body.is_taxable !== undefined && body.is_taxable !== null) {
    updates.isTaxable = Boolean(body.is_taxable) ? 1 : 0;
  }
  if (body.show_in_menu !== undefined && body.show_in_menu !== null) {
    updates.showInMenu = Boolean(body.show_in_menu) ? 1 : 0;
  }
  if (body.is_active !== undefined && body.is_active !== null) {
    updates.isActive = Boolean(body.is_active) ? 1 : 0;
  }
  if (body.sort_order !== undefined && body.sort_order !== null) {
    const so = typeof body.sort_order === "number" ? Math.trunc(body.sort_order) : Number.parseInt(String(body.sort_order), 10);
    if (!Number.isInteger(so)) {
      sendError(res, 400, "INVALID_SORT", "sort_order must be an integer.");
      return;
    }
    updates.sortOrder = so;
  }
  const hasKitchen = Object.prototype.hasOwnProperty.call(body, "kitchen_id");
  const hasGroup = Object.prototype.hasOwnProperty.call(body, "station_group_id");
  if (hasKitchen && hasGroup) {
    sendError(res, 400, "INVALID_BODY", "Send only one of kitchen_id or station_group_id.");
    return;
  }
  // Sprint 29 — station group assignment (XOR with kitchen_id).
  if (hasGroup) {
    const rawG = body.station_group_id;
    if (rawG === null) {
      sendError(
        res,
        400,
        "INVALID_BODY",
        "Station group assignment cannot be cleared via null. Assign a kitchen instead."
      );
      return;
    }
    const gid = typeof rawG === "number" ? rawG : Number.parseInt(String(rawG ?? ""), 10);
    if (!Number.isInteger(gid)) {
      sendError(res, 400, "INVALID_BODY", "station_group_id must be an integer.");
      return;
    }
    if (current.branchId == null) {
      sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Item has no branch — cannot assign a station group.");
      return;
    }
    const grp = db
      .select({ id: stationGroups.id })
      .from(stationGroups)
      .where(and(eq(stationGroups.id, gid), eq(stationGroups.branchId, current.branchId), eq(stationGroups.isActive, 1)))
      .get();
    if (!grp) {
      sendError(res, 400, "INVALID_STATION_GROUP", "Selected station group does not exist for this branch.");
      return;
    }
    updates.stationGroupId = gid;
    updates.kitchenId = null;
  }
  // Sprint 28/29 — kitchen assignment …
  if (hasKitchen) {
    const raw = body.kitchen_id;
    if (raw === null) {
      sendError(
        res,
        400,
        "INVALID_KITCHEN",
        "Kitchen assignment cannot be cleared. Choose another kitchen instead."
      );
      return;
    }
    const parsed = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? ""), 10);
    if (!Number.isInteger(parsed)) {
      sendError(res, 400, "INVALID_KITCHEN", "kitchen_id must be an integer.");
      return;
    }
    if (current.branchId == null) {
      sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Item has no branch — cannot assign a kitchen.");
      return;
    }
    const kitchen = db
      .select({ id: kitchens.id, isActive: kitchens.isActive })
      .from(kitchens)
      .where(and(eq(kitchens.id, parsed), eq(kitchens.branchId, current.branchId)))
      .get();
    if (!kitchen) {
      sendError(res, 400, "INVALID_KITCHEN", "Selected kitchen does not exist for this branch.");
      return;
    }
    if (kitchen.isActive !== 1) {
      sendError(res, 400, "KITCHEN_INACTIVE", "Selected kitchen is inactive.");
      return;
    }
    updates.kitchenId = parsed;
    updates.stationGroupId = null;
  }
  if (Object.keys(updates).length === 0) {
    sendError(res, 400, "NO_CHANGES", "No valid fields to update.");
    return;
  }
  db
    .update(items)
    .set({ ...updates, updatedAt: sql`(datetime('now'))` })
    .where(eq(items.id, id))
    .run();
  const updated = db.select().from(items).where(eq(items.id, id)).get();
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not update item.");
    return;
  }
  const userId = getUserId(req);
  const wasActive = current.isActive === 1;
  const nowActive = updated.isActive === 1;
  if (wasActive !== nowActive) {
    insertAuditLog({
      userId,
      action: nowActive ? "ITEM_ENABLED" : "ITEM_DISABLED",
      entityType: "item",
      entityId: id,
      oldValue: { isActive: wasActive },
      newValue: { isActive: nowActive },
    });
    emitMenuChanged("item", id, nowActive ? "ENABLED" : "DISABLED");
  }
  const otherChanged =
    updated.name !== current.name ||
    updated.isTaxable !== current.isTaxable ||
    updated.showInMenu !== current.showInMenu ||
    updated.sortOrder !== current.sortOrder;
  if (otherChanged) {
    insertAuditLog({
      userId,
      action: "ITEM_UPDATED",
      entityType: "item",
      entityId: id,
      oldValue: {
        name: current.name,
        isTaxable: Boolean(current.isTaxable),
        showInMenu: Boolean(current.showInMenu),
        sortOrder: current.sortOrder,
      },
      newValue: {
        name: updated.name,
        isTaxable: Boolean(updated.isTaxable),
        showInMenu: Boolean(updated.showInMenu),
        sortOrder: updated.sortOrder,
      },
    });
    emitMenuChanged("item", id, "UPDATED");
  }
  // Sprint 28 — separate audit row when the kitchen assignment actually changes.
  // Keeps the existing "meaningful-change-only" audit rule intact and lets admins
  // trace kitchen routing decisions independently of other item edits.
  const kitchenRouteChanged =
    (updated.kitchenId ?? null) !== (current.kitchenId ?? null) ||
    (updated.stationGroupId ?? null) !== (current.stationGroupId ?? null);
  if (kitchenRouteChanged) {
    insertAuditLog({
      userId,
      branchId: current.branchId,
      action: "ITEM_KITCHEN_ASSIGNED",
      entityType: "item",
      entityId: id,
      oldValue: { kitchen_id: current.kitchenId ?? null, station_group_id: current.stationGroupId ?? null },
      newValue: { kitchen_id: updated.kitchenId ?? null, station_group_id: updated.stationGroupId ?? null },
    });
    if (current.branchId) {
      recordSyncEventFromRequest(req, "KITCHEN_UPDATED", {
        branch_id: current.branchId,
        item_id: id,
        kitchen_id: updated.kitchenId ?? null,
        station_group_id: updated.stationGroupId ?? null,
      });
      emitKitchenUpdated({
        branch_id: current.branchId,
        item_id: id,
        kitchen_id: updated.kitchenId ?? null,
        station_group_id: updated.stationGroupId ?? null,
      });
    }
    emitMenuChanged("item", id, "UPDATED");
  }
  const vRows = db.select().from(variants).where(eq(variants.itemId, id)).orderBy(asc(variants.sortOrder)).all();
  const mRows = db.select().from(modifiers).where(eq(modifiers.itemId, id)).orderBy(asc(modifiers.id)).all();
  const { incomplete, incompleteReason } = computeIncomplete(vRows);
  sendSuccess(res, {
    id: updated.id,
    categoryId: updated.categoryId,
    name: updated.name,
    isTaxable: Boolean(updated.isTaxable),
    showInMenu: Boolean(updated.showInMenu),
    isActive: Boolean(updated.isActive),
    sortOrder: updated.sortOrder,
    kitchenId: updated.kitchenId ?? null,
    stationGroupId: updated.stationGroupId ?? null,
    incomplete,
    incompleteReason,
    variants: vRows.map(mapVariantRow),
    modifiers: mRows.map(mapModifierRow),
  });
});

router.delete("/items/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid item id.");
    return;
  }
  const db = getDb();
  const current = db.select().from(items).where(eq(items.id, id)).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Item not found.");
    return;
  }
  const userId = getUserId(req);
  if (itemHasOrderReferences(db, id)) {
    db.update(items).set({ isActive: 0, updatedAt: sql`(datetime('now'))` }).where(eq(items.id, id)).run();
    insertAuditLog({
      userId,
      action: "ITEM_DELETED",
      entityType: "item",
      entityId: id,
      oldValue: { name: current.name },
      newValue: { softDeleted: true, reason: "referenced_in_orders" },
    });
    emitMenuChanged("item", id, "DISABLED");
    sendSuccess(res, { softDeleted: true });
    return;
  }
  const sqlite = getSqlite();
  sqlite.transaction(() => {
    db.delete(modifiers).where(eq(modifiers.itemId, id)).run();
    db.delete(variants).where(eq(variants.itemId, id)).run();
    db.delete(items).where(eq(items.id, id)).run();
  })();
  insertAuditLog({
    userId,
    action: "ITEM_DELETED",
    entityType: "item",
    entityId: id,
    oldValue: { name: current.name },
    newValue: null,
  });
  emitMenuChanged("item", id, "DELETED");
  sendSuccess(res, { deleted: true });
});

// --- Variants ---

router.post("/items/:id/variants", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const itemId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(itemId)) {
    sendError(res, 400, "INVALID_ID", "Invalid item id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const nameRaw = typeof body.name === "string" ? toDisplayName(body.name) : "";
  const priceRaw = body.price;
  const price =
    typeof priceRaw === "number" ? Math.trunc(priceRaw) : typeof priceRaw === "string" ? Number.parseInt(priceRaw, 10) : NaN;
  if (!nameRaw) {
    sendError(res, 400, "INVALID_NAME", "Variant name is required.");
    return;
  }
  if (!Number.isInteger(price) || price <= 0) {
    sendError(res, 400, "INVALID_PRICE", "price must be a positive integer (minor units).");
    return;
  }
  const db = getDb();
  const itemRow = db
    .select()
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.branchId, branchId)))
    .get();
  if (!itemRow) {
    sendError(res, 404, "NOT_FOUND", "Item not found.");
    return;
  }
  const dup = db
    .select({ id: variants.id })
    .from(variants)
    .where(and(eq(variants.itemId, itemId), eq(variants.name, nameRaw)))
    .get();
  if (dup) {
    sendError(res, 400, "DUPLICATE_NAME", "A variant with this name already exists for this item.");
    return;
  }
  const maxSort =
    db
      .select({ m: sql<number | null>`max(${variants.sortOrder})` })
      .from(variants)
      .where(eq(variants.itemId, itemId))
      .get()?.m ?? -1;
  let newId: number;
  try {
    const ins = db
      .insert(variants)
      .values({
        branchId,
        itemId,
        name: nameRaw,
        price,
        isActive: 1,
        sortOrder: Number(maxSort) + 1,
        hasRecipe: 0,
      })
      .run();
    newId = Number(ins.lastInsertRowid);
  } catch {
    sendError(res, 400, "DUPLICATE_NAME", "A variant with this name already exists for this item.");
    return;
  }
  const created = db.select().from(variants).where(eq(variants.id, newId)).get();
  if (!created) {
    sendError(res, 500, "CREATE_FAILED", "Could not create variant.");
    return;
  }
  insertAuditLog({
    userId: getUserId(req),
    action: "VARIANT_CREATED",
    entityType: "variant",
    entityId: newId,
    oldValue: null,
    newValue: { itemId, name: created.name, price: created.price, isActive: true },
  });
  emitMenuChanged("variant", newId, "CREATED");
  emitMenuChanged("item", itemId, "UPDATED");
  sendSuccess(res, mapVariantRow(created));
});

router.put("/variants/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid variant id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const db = getDb();
  const current = db.select().from(variants).where(eq(variants.id, id)).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Variant not found.");
    return;
  }
  const updates: Partial<Pick<typeof variants.$inferInsert, "name" | "price" | "isActive" | "sortOrder">> = {};
  if (typeof body.name === "string") {
    const n = toDisplayName(body.name);
    if (!n) {
      sendError(res, 400, "INVALID_NAME", "Variant name cannot be empty.");
      return;
    }
    const dup = db
      .select({ id: variants.id })
      .from(variants)
      .where(and(eq(variants.itemId, current.itemId), eq(variants.name, n), ne(variants.id, id)))
      .get();
    if (dup) {
      sendError(res, 400, "DUPLICATE_NAME", "A variant with this name already exists for this item.");
      return;
    }
    updates.name = n;
  }
  if (body.price !== undefined && body.price !== null) {
    const price =
      typeof body.price === "number" ? Math.trunc(body.price) : Number.parseInt(String(body.price), 10);
    if (!Number.isInteger(price) || price <= 0) {
      sendError(res, 400, "INVALID_PRICE", "price must be a positive integer (minor units).");
      return;
    }
    updates.price = price;
  }
  if (body.is_active !== undefined && body.is_active !== null) {
    updates.isActive = Boolean(body.is_active) ? 1 : 0;
  }
  if (body.sort_order !== undefined && body.sort_order !== null) {
    const so = typeof body.sort_order === "number" ? Math.trunc(body.sort_order) : Number.parseInt(String(body.sort_order), 10);
    if (!Number.isInteger(so)) {
      sendError(res, 400, "INVALID_SORT", "sort_order must be an integer.");
      return;
    }
    updates.sortOrder = so;
  }
  if (Object.keys(updates).length === 0) {
    sendError(res, 400, "NO_CHANGES", "No valid fields to update.");
    return;
  }
  try {
    db
      .update(variants)
      .set({ ...updates, updatedAt: sql`(datetime('now'))` })
      .where(eq(variants.id, id))
      .run();
  } catch {
    sendError(res, 400, "DUPLICATE_NAME", "A variant with this name already exists for this item.");
    return;
  }
  const updated = db.select().from(variants).where(eq(variants.id, id)).get();
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not update variant.");
    return;
  }
  const userId = getUserId(req);
  if (updated.price !== current.price) {
    insertAuditLog({
      userId,
      action: "VARIANT_PRICE_CHANGED",
      entityType: "variant",
      entityId: id,
      oldValue: { price: current.price },
      newValue: { price: updated.price },
    });
  }
  const wasActive = current.isActive === 1;
  const nowActive = updated.isActive === 1;
  if (wasActive !== nowActive) {
    insertAuditLog({
      userId,
      action: nowActive ? "VARIANT_ENABLED" : "VARIANT_DISABLED",
      entityType: "variant",
      entityId: id,
      oldValue: { isActive: wasActive },
      newValue: { isActive: nowActive },
    });
  }
  if (updated.name !== current.name || updated.sortOrder !== current.sortOrder) {
    insertAuditLog({
      userId,
      action: "VARIANT_UPDATED",
      entityType: "variant",
      entityId: id,
      oldValue: { name: current.name, sortOrder: current.sortOrder },
      newValue: { name: updated.name, sortOrder: updated.sortOrder },
    });
  }

  if (wasActive !== nowActive) {
    emitMenuChanged("variant", id, nowActive ? "ENABLED" : "DISABLED");
  } else {
    emitMenuChanged("variant", id, "UPDATED");
  }
  emitMenuChanged("item", current.itemId, "UPDATED");

  sendSuccess(res, mapVariantRow(updated));
});

router.delete("/variants/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid variant id.");
    return;
  }
  const db = getDb();
  const current = db.select().from(variants).where(eq(variants.id, id)).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Variant not found.");
    return;
  }
  const itemId = current.itemId;
  const userId = getUserId(req);
  if (variantHasOrderReferences(db, id)) {
    db.update(variants).set({ isActive: 0, updatedAt: sql`(datetime('now'))` }).where(eq(variants.id, id)).run();
    insertAuditLog({
      userId,
      action: "VARIANT_DELETED",
      entityType: "variant",
      entityId: id,
      oldValue: { name: current.name, price: current.price },
      newValue: { softDeleted: true, reason: "referenced_in_orders" },
    });
    emitMenuChanged("variant", id, "DISABLED");
    emitMenuChanged("item", itemId, "UPDATED");
    sendSuccess(res, { softDeleted: true });
    return;
  }
  db.delete(variants).where(eq(variants.id, id)).run();
  insertAuditLog({
    userId,
    action: "VARIANT_DELETED",
    entityType: "variant",
    entityId: id,
    oldValue: { name: current.name, price: current.price },
    newValue: null,
  });
  emitMenuChanged("variant", id, "DELETED");
  emitMenuChanged("item", itemId, "UPDATED");
  sendSuccess(res, { deleted: true });
});

// --- Modifiers ---

router.post("/items/:id/modifiers", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const itemId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(itemId)) {
    sendError(res, 400, "INVALID_ID", "Invalid item id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const nameRaw = typeof body.name === "string" ? toDisplayName(body.name) : "";
  const priceRaw = body.price;
  const price =
    priceRaw === undefined || priceRaw === null
      ? 0
      : typeof priceRaw === "number"
        ? Math.trunc(priceRaw)
        : Number.parseInt(String(priceRaw), 10);
  if (!nameRaw) {
    sendError(res, 400, "INVALID_NAME", "Modifier name is required.");
    return;
  }
  if (!Number.isInteger(price) || price < 0) {
    sendError(res, 400, "INVALID_PRICE", "price must be a non-negative integer (minor units).");
    return;
  }
  const db = getDb();
  const itemRow = db
    .select()
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.branchId, branchId)))
    .get();
  if (!itemRow) {
    sendError(res, 404, "NOT_FOUND", "Item not found.");
    return;
  }
  const ins = db.insert(modifiers).values({ branchId, itemId, name: nameRaw, price, isActive: 1 }).run();
  const newId = Number(ins.lastInsertRowid);
  const created = db.select().from(modifiers).where(eq(modifiers.id, newId)).get();
  if (!created) {
    sendError(res, 500, "CREATE_FAILED", "Could not create modifier.");
    return;
  }
  insertAuditLog({
    userId: getUserId(req),
    action: "MODIFIER_CREATED",
    entityType: "modifier",
    entityId: newId,
    oldValue: null,
    newValue: { itemId, name: created.name, price: created.price },
  });
  emitMenuChanged("modifier", newId, "CREATED");
  emitMenuChanged("item", itemId, "UPDATED");
  sendSuccess(res, mapModifierRow(created));
});

router.put("/modifiers/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid modifier id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const db = getDb();
  const current = db.select().from(modifiers).where(eq(modifiers.id, id)).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Modifier not found.");
    return;
  }
  const updates: Partial<typeof modifiers.$inferInsert> = {};
  if (typeof body.name === "string") {
    const n = toDisplayName(body.name);
    if (!n) {
      sendError(res, 400, "INVALID_NAME", "Modifier name cannot be empty.");
      return;
    }
    updates.name = n;
  }
  if (body.price !== undefined && body.price !== null) {
    const price =
      typeof body.price === "number" ? Math.trunc(body.price) : Number.parseInt(String(body.price), 10);
    if (!Number.isInteger(price) || price < 0) {
      sendError(res, 400, "INVALID_PRICE", "price must be a non-negative integer (minor units).");
      return;
    }
    updates.price = price;
  }
  if (body.is_active !== undefined && body.is_active !== null) {
    updates.isActive = Boolean(body.is_active) ? 1 : 0;
  }
  if (Object.keys(updates).length === 0) {
    sendError(res, 400, "NO_CHANGES", "No valid fields to update.");
    return;
  }
  db.update(modifiers).set(updates).where(eq(modifiers.id, id)).run();
  const updated = db.select().from(modifiers).where(eq(modifiers.id, id)).get();
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not update modifier.");
    return;
  }
  const userId = getUserId(req);
  if (updated.name !== current.name || updated.price !== current.price || updated.isActive !== current.isActive) {
    insertAuditLog({
      userId,
      action: "MODIFIER_UPDATED",
      entityType: "modifier",
      entityId: id,
      oldValue: {
        name: current.name,
        price: current.price,
        isActive: Boolean(current.isActive),
      },
      newValue: {
        name: updated.name,
        price: updated.price,
        isActive: Boolean(updated.isActive),
      },
    });
  }
  emitMenuChanged("modifier", id, "UPDATED");
  emitMenuChanged("item", current.itemId, "UPDATED");
  sendSuccess(res, mapModifierRow(updated));
});

router.delete("/modifiers/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_MENU")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid modifier id.");
    return;
  }
  const db = getDb();
  const current = db.select().from(modifiers).where(eq(modifiers.id, id)).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Modifier not found.");
    return;
  }
  const userId = getUserId(req);
  if (modifierHasOrderReferences(db, id)) {
    db.update(modifiers).set({ isActive: 0 }).where(eq(modifiers.id, id)).run();
    insertAuditLog({
      userId,
      action: "MODIFIER_DELETED",
      entityType: "modifier",
      entityId: id,
      oldValue: { name: current.name, price: current.price },
      newValue: { softDeleted: true },
    });
    emitMenuChanged("modifier", id, "DISABLED");
    emitMenuChanged("item", current.itemId, "UPDATED");
    sendSuccess(res, { softDeleted: true });
    return;
  }
  db.delete(modifiers).where(eq(modifiers.id, id)).run();
  insertAuditLog({
    userId,
    action: "MODIFIER_DELETED",
    entityType: "modifier",
    entityId: id,
    oldValue: { name: current.name, price: current.price },
    newValue: null,
  });
  emitMenuChanged("modifier", id, "DELETED");
  emitMenuChanged("item", current.itemId, "UPDATED");
  sendSuccess(res, { deleted: true });
});

export const menuRouter = router;
