import { Router } from "express";
import type { Request, Response } from "express";
import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { getDb, getSqlite } from "../db";
import {
  floors,
  items,
  kitchenConfig,
  kitchens,
  kotBatches,
  orders,
  roles,
  users,
} from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import {
  LEGACY_KITCHEN_PUT_MODES,
  legacyApiModeToRouting,
  routingModeToLegacy,
  type LegacyKitchenApiMode,
} from "../lib/kitchen-routing-mode-map";
import { emitKitchenUpdated } from "../lib/order-events";
import { checkAnyPermission, checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { invalidatePosDataCache } from "../lib/pos-menu-cache";

const router = Router();

type KitchenMode = LegacyKitchenApiMode;

const requireBranchId = (
  req: { branch?: { id?: string } | null },
  res: Parameters<typeof sendError>[0]
): string | null => {
  const id = req.branch?.id;
  if (!id) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return id;
};

const getUserId = (req: { auth?: { sub?: string } }): number | null => {
  const n = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(n) ? n : null;
};

const fetchBranchMode = (branchId: string): KitchenMode => {
  const row = getDb()
    .select({ routingMode: kitchenConfig.routingMode })
    .from(kitchenConfig)
    .where(eq(kitchenConfig.branchId, branchId))
    .get();
  return routingModeToLegacy(row?.routingMode);
};

const ensureBranchConfigRow = (branchId: string): KitchenMode => {
  const db = getDb();
  const row = db
    .select({ routingMode: kitchenConfig.routingMode })
    .from(kitchenConfig)
    .where(eq(kitchenConfig.branchId, branchId))
    .get();
  if (row) {
    return routingModeToLegacy(row.routingMode);
  }
  db.insert(kitchenConfig).values({ branchId, routingMode: "SINGULAR" }).run();
  return "SINGULAR";
};

const countAssignedStaff = (branchId: string, kitchenId: number): number => {
  const db = getDb();
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(users)
    .where(and(eq(users.branchId, branchId), eq(users.kitchenId, kitchenId), eq(users.isActive, 1)))
    .get();
  return Number(row?.c ?? 0);
};

const countAssignedItems = (branchId: string, kitchenId: number): number => {
  const db = getDb();
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(items)
    .where(and(eq(items.branchId, branchId), eq(items.kitchenId, kitchenId), eq(items.isActive, 1)))
    .get();
  return Number(row?.c ?? 0);
};

const countUnassignedItems = (branchId: string): number => {
  const db = getDb();
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(items)
    .where(
      and(
        eq(items.branchId, branchId),
        eq(items.isActive, 1),
        sql`${items.kitchenId} IS NULL`,
        sql`COALESCE(${items.stationGroupId}, 0) = 0`
      )
    )
    .get();
  return Number(row?.c ?? 0);
};

const countItemsAssignedToKitchen = (branchId: string, kitchenId: number): number => {
  const db = getDb();
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(items)
    .where(and(eq(items.branchId, branchId), eq(items.kitchenId, kitchenId)))
    .get();
  return Number(row?.c ?? 0);
};

const countBlockingActiveOrders = (branchId: string): number => {
  const db = getDb();
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(orders)
    .where(
      and(eq(orders.branchId, branchId), inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED"]))
    )
    .get();
  return Number(row?.c ?? 0);
};

const getMainKitchen = (branchId: string): typeof kitchens.$inferSelect | null => {
  return (
    getDb()
      .select()
      .from(kitchens)
      .where(and(eq(kitchens.branchId, branchId), eq(kitchens.isMain, 1)))
      .get() ?? null
  );
};

interface SerializedKitchen {
  id: number;
  name: string;
  mode: KitchenMode;
  floor_id: number;
  floor_name: string | null;
  is_active: boolean;
  is_main: boolean;
  pending_singular_activation: boolean;
  assigned_staff_count: number;
  assigned_item_count: number;
  created_at: string;
  updated_at: string;
}

const serializeKitchen = (
  branchId: string,
  row: typeof kitchens.$inferSelect,
  floorName: string | null,
  branchLegacyMode: KitchenMode
): SerializedKitchen => ({
  id: row.id,
  name: row.name,
  mode: branchLegacyMode,
  floor_id: row.floorId,
  floor_name: floorName,
  is_active: row.isActive === 1,
  is_main: row.isMain === 1,
  pending_singular_activation: false,
  assigned_staff_count: countAssignedStaff(branchId, row.id),
  assigned_item_count: countAssignedItems(branchId, row.id),
  created_at: row.createdAt,
  updated_at: row.updatedAt,
});

const loadKitchenWithFloor = (branchId: string, id: number): SerializedKitchen | null => {
  const db = getDb();
  const row = db
    .select({ k: kitchens, floorName: floors.name })
    .from(kitchens)
    .leftJoin(floors, eq(kitchens.floorId, floors.id))
    .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
    .get();
  if (!row) {
    return null;
  }
  return serializeKitchen(branchId, row.k, row.floorName ?? null, fetchBranchMode(branchId));
};

const audit = (
  req: Parameters<typeof recordSyncEventFromRequest>[0],
  branchId: string,
  action: string,
  entityId: number | null,
  oldValue: unknown,
  newValue: unknown
): void => {
  const userId = getUserId(req);
  insertAuditLog({
    userId,
    branchId,
    action,
    entityType: "kitchen",
    entityId,
    oldValue,
    newValue,
  });
};

/** Shared by `GET/PUT /api/kitchens/config` and `GET/PUT /api/kitchen-config`. */
export const getBranchKitchenConfig = (req: Request, res: Response): void => {
  if (!checkAnyPermission(req, res, ["ACCESS_SETTINGS", "ACCESS_ORDERS", "ACCESS_MENU"])) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  ensureBranchConfigRow(branchId);
  const db = getDb();
  const cfgRow = db
    .select({ routingMode: kitchenConfig.routingMode })
    .from(kitchenConfig)
    .where(eq(kitchenConfig.branchId, branchId))
    .get();
  const routingMode = (cfgRow?.routingMode ?? "SINGULAR") as "SINGULAR" | "MENU" | "FLOOR";
  const mode = fetchBranchMode(branchId);
  sendSuccess(res, {
    routing_mode: routingMode,
    mode,
    unassigned_item_count: mode === "SINGULAR" ? 0 : countUnassignedItems(branchId),
  });
};

export const putBranchKitchenConfig = (req: Request, res: Response): void => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const routingRaw = typeof body.routing_mode === "string" ? body.routing_mode.trim().toUpperCase() : "";
  const legacyRaw = typeof body.mode === "string" ? body.mode.trim().toUpperCase() : "";
  const modeIn = routingRaw || legacyRaw;
  if (!LEGACY_KITCHEN_PUT_MODES.has(modeIn)) {
    sendError(
      res,
      400,
      "INVALID_MODE",
      "routing_mode (or legacy mode) must be SINGULAR, MENU, FLOOR, FLOOR_LOCKED, or UNIVERSAL."
    );
    return;
  }
  const newRouting = legacyApiModeToRouting(modeIn);
  const newMode = routingModeToLegacy(newRouting);
  const db = getDb();
  const sqlite = getSqlite();
  ensureBranchConfigRow(branchId);
  const cfgRow = db
    .select({ routingMode: kitchenConfig.routingMode })
    .from(kitchenConfig)
    .where(eq(kitchenConfig.branchId, branchId))
    .get();
  const beforeRouting = cfgRow?.routingMode ?? "SINGULAR";
  const before = routingModeToLegacy(beforeRouting);
  if (beforeRouting === newRouting) {
    sendSuccess(res, {
      routing_mode: newRouting,
      mode: newMode,
      unassigned_item_count: newMode === "SINGULAR" ? 0 : countUnassignedItems(branchId),
    });
    return;
  }

  const blocking = countBlockingActiveOrders(branchId);
  const cancelOutstanding =
    body.cancel_outstanding_orders === true ||
    body.cancel_outstanding_orders === 1 ||
    body.cancel_outstanding_orders === "true";
  if (blocking > 0 && !cancelOutstanding) {
    sendError(res, 400, "ACTIVE_ORDERS_BLOCK_MODE", "There are ongoing orders in this branch. Mode switching is not allowed until they are resolved.", {
      active_order_count: blocking,
    });
    return;
  }

  const toSingular = newMode === "SINGULAR" && before !== "SINGULAR";
  const fromSingular = before === "SINGULAR" && newMode !== "SINGULAR";
  const optionRaw = typeof body.option === "string" ? body.option.trim().toUpperCase() : "";
  if (toSingular && optionRaw !== "REDIRECT" && optionRaw !== "DISABLE_ITEMS") {
    sendError(res, 400, "OPTION_REQUIRED", "Switching to Singular mode requires option REDIRECT or DISABLE_ITEMS.");
    return;
  }

  const main = getMainKitchen(branchId);
  if (toSingular && !main) {
    sendError(res, 400, "NO_MAIN_KITCHEN", "Main kitchen is missing for this branch.");
    return;
  }

  const userId = getUserId(req);
  const now = sql`(datetime('now'))` as unknown as string;

  try {
    sqlite.transaction(() => {
      if (blocking > 0 && cancelOutstanding) {
        db.update(orders)
          .set({
            status: "CANCELLED",
            cancelReason: "Kitchen mode switched by admin",
            cancelledBy: userId ?? undefined,
            cancelledAt: now,
            updatedAt: now,
          })
          .where(and(eq(orders.branchId, branchId), inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED"])))
          .run();
        audit(req, branchId, "KITCHEN_MODE_SWITCHED_WITH_ORDER_CANCELLATION", null, null, {
          cancelled_order_count: blocking,
        });
      }

      if (toSingular && main) {
        const victims = db
          .select()
          .from(kitchens)
          .where(and(eq(kitchens.branchId, branchId), eq(kitchens.isActive, 1), eq(kitchens.isMain, 0)))
          .all();
        for (const k of victims) {
          if (optionRaw === "REDIRECT") {
            db.update(kitchens)
              .set({
                isActive: 0,
                deactivatedByModeSwitch: 1,
                fallbackKitchenId: main.id,
                updatedAt: now,
              })
              .where(eq(kitchens.id, k.id))
              .run();
          } else {
            db.update(kitchens)
              .set({
                isActive: 0,
                deactivatedByModeSwitch: 1,
                fallbackKitchenId: null,
                updatedAt: now,
              })
              .where(eq(kitchens.id, k.id))
              .run();
            db.update(items)
              .set({ isActive: 0, deactivatedWithKitchen: 1, updatedAt: now })
              .where(and(eq(items.branchId, branchId), eq(items.kitchenId, k.id)))
              .run();
          }
        }
      }

      if (fromSingular) {
        const reactivated = db
          .select()
          .from(kitchens)
          .where(and(eq(kitchens.branchId, branchId), eq(kitchens.deactivatedByModeSwitch, 1)))
          .all();
        for (const k of reactivated) {
          db.update(kitchens)
            .set({
              isActive: 1,
              deactivatedByModeSwitch: 0,
              fallbackKitchenId: null,
              updatedAt: now,
            })
            .where(eq(kitchens.id, k.id))
            .run();
          db.update(items)
            .set({ isActive: 1, deactivatedWithKitchen: 0, updatedAt: now })
            .where(and(eq(items.branchId, branchId), eq(items.kitchenId, k.id), eq(items.deactivatedWithKitchen, 1)))
            .run();
        }
      }

      db.update(kitchenConfig)
        .set({ routingMode: newRouting, updatedAt: now })
        .where(eq(kitchenConfig.branchId, branchId))
        .run();
    })();
  } catch (e) {
    console.error("[kitchens/config update]", e);
    sendError(res, 500, "UPDATE_FAILED", "Could not update the kitchen mode. Please try again.");
    return;
  }

  audit(req, branchId, "KITCHEN_MODE_UPDATED", null, { mode: before, option: toSingular ? optionRaw : undefined }, { mode: newMode });
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", { branch_id: branchId, mode: newMode });
  emitKitchenUpdated({ branch_id: branchId, mode: newMode });
  invalidatePosDataCache(branchId);

  sendSuccess(res, {
    routing_mode: newRouting,
    mode: newMode,
    unassigned_item_count: newMode === "SINGULAR" ? 0 : countUnassignedItems(branchId),
  });
};

router.get("/", (req, res) => {
  if (!checkAnyPermission(req, res, ["ACCESS_SETTINGS", "ACCESS_ORDERS", "ACCESS_MENU"])) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const activeOnly =
    req.query.active_only === "true" || req.query.active_only === "1";
  const db = getDb();
  const conds = activeOnly
    ? and(eq(kitchens.branchId, branchId), eq(kitchens.isActive, 1))
    : eq(kitchens.branchId, branchId);
  const rows = db
    .select({ k: kitchens, floorName: floors.name })
    .from(kitchens)
    .leftJoin(floors, eq(kitchens.floorId, floors.id))
    .where(conds)
    .orderBy(asc(kitchens.id))
    .all();
  const legacyMode = fetchBranchMode(branchId);
  sendSuccess(res, {
    kitchens: rows.map((r) => serializeKitchen(branchId, r.k, r.floorName ?? null, legacyMode)),
  });
});

router.get("/floors", (req, res) => {
  if (!checkAnyPermission(req, res, ["ACCESS_SETTINGS", "ACCESS_ORDERS", "ACCESS_MENU"])) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const db = getDb();
  const rows = db
    .select({ id: floors.id, name: floors.name, isDefault: floors.isDefault })
    .from(floors)
    .where(and(eq(floors.branchId, branchId), eq(floors.isActive, 1)))
    .orderBy(asc(floors.sortOrder), asc(floors.id))
    .all();
  sendSuccess(res, {
    floors: rows.map((r) => ({ id: r.id, name: r.name, is_default: (r.isDefault ?? 0) === 1 })),
  });
});

router.get("/:id/check-deactivation-impact", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid kitchen id.");
    return;
  }
  const db = getDb();
  const row = db
    .select()
    .from(kitchens)
    .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
    .get();
  if (!row) {
    sendError(res, 404, "NOT_FOUND", "Kitchen not found.");
    return;
  }
  const chained = db
    .select({ id: kitchens.id, name: kitchens.name })
    .from(kitchens)
    .where(and(eq(kitchens.branchId, branchId), eq(kitchens.fallbackKitchenId, id)))
    .all();
  const available = db
    .select({ id: kitchens.id, name: kitchens.name })
    .from(kitchens)
    .where(and(eq(kitchens.branchId, branchId), eq(kitchens.isActive, 1), ne(kitchens.id, id)))
    .orderBy(asc(kitchens.name))
    .all();
  sendSuccess(res, {
    affected_items_count: countItemsAssignedToKitchen(branchId, id),
    chained_kitchens: chained.map((c) => ({ id: c.id, name: c.name })),
    available_fallback_kitchens: available.map((c) => ({ id: c.id, name: c.name })),
  });
});

router.get("/config", getBranchKitchenConfig);
router.put("/config", putBranchKitchenConfig);

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const nameRaw = typeof body.name === "string" ? toDisplayName(body.name) : "";
  if (!nameRaw) {
    sendError(res, 400, "INVALID_NAME", "Kitchen name is required.");
    return;
  }
  if (nameRaw.length > 60) {
    sendError(res, 400, "INVALID_NAME", "Kitchen name must be 60 characters or fewer.");
    return;
  }
  const routingLegacy = ensureBranchConfigRow(branchId);
  const db = getDb();
  const rawFloor = body.floor_id;
  const floorParsed = typeof rawFloor === "number" ? rawFloor : Number.parseInt(String(rawFloor ?? ""), 10);
  if (!Number.isInteger(floorParsed)) {
    sendError(res, 400, "INVALID_FLOOR", "Floor is required for every kitchen.");
    return;
  }
  const floor = db
    .select({ id: floors.id })
    .from(floors)
    .where(and(eq(floors.id, floorParsed), eq(floors.branchId, branchId), eq(floors.isActive, 1)))
    .get();
  if (!floor) {
    sendError(res, 400, "INVALID_FLOOR", "Selected floor does not exist for this branch.");
    return;
  }
  const floorId = floorParsed;

  const dup = db
    .select({ id: kitchens.id })
    .from(kitchens)
    .where(and(eq(kitchens.branchId, branchId), eq(kitchens.name, nameRaw)))
    .get();
  if (dup) {
    sendError(res, 400, "DUPLICATE_NAME", "A kitchen with this name already exists in this branch.");
    return;
  }

  const isActive = routingLegacy === "SINGULAR" ? 0 : 1;
  let newId: number;
  try {
    const ins = db
      .insert(kitchens)
      .values({
        branchId,
        name: nameRaw,
        floorId,
        isActive,
        isMain: 0,
        deactivatedByModeSwitch: 0,
      })
      .run();
    newId = Number(ins.lastInsertRowid);
  } catch {
    sendError(res, 400, "DUPLICATE_NAME", "A kitchen with this name already exists in this branch.");
    return;
  }
  const created = loadKitchenWithFloor(branchId, newId);
  if (!created) {
    sendError(res, 500, "CREATE_FAILED", "Could not load the created kitchen.");
    return;
  }
  audit(req, branchId, "KITCHEN_CREATED", newId, null, created);
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", { branch_id: branchId, kitchen_id: newId });
  emitKitchenUpdated({ branch_id: branchId, kitchen_id: newId });
  invalidatePosDataCache(branchId);
  sendSuccess(res, created);
});

router.put("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid kitchen id.");
    return;
  }
  const db = getDb();
  const current = db
    .select()
    .from(kitchens)
    .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
    .get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Kitchen not found.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const patch: Partial<typeof kitchens.$inferInsert> = {};

  if (Object.prototype.hasOwnProperty.call(body, "name")) {
    const nameRaw = typeof body.name === "string" ? toDisplayName(body.name) : "";
    if (!nameRaw) {
      sendError(res, 400, "INVALID_NAME", "Kitchen name cannot be empty.");
      return;
    }
    if (nameRaw !== current.name) {
      const dup = db
        .select({ id: kitchens.id })
        .from(kitchens)
        .where(and(eq(kitchens.branchId, branchId), eq(kitchens.name, nameRaw), ne(kitchens.id, id)))
        .get();
      if (dup) {
        sendError(res, 400, "DUPLICATE_NAME", "A kitchen with this name already exists in this branch.");
        return;
      }
      patch.name = nameRaw;
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, "floor_id")) {
    const raw = body.floor_id;
    if (raw === null || raw === "") {
      sendError(res, 400, "INVALID_FLOOR", "Floor cannot be removed from a kitchen.");
      return;
    }
    const parsed = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
    if (!Number.isInteger(parsed)) {
      sendError(res, 400, "INVALID_FLOOR", "Floor id must be an integer.");
      return;
    }
    const floor = db
      .select({ id: floors.id })
      .from(floors)
      .where(and(eq(floors.id, parsed), eq(floors.branchId, branchId)))
      .get();
    if (!floor) {
      sendError(res, 400, "INVALID_FLOOR", "Selected floor does not exist for this branch.");
      return;
    }
    patch.floorId = parsed;
  }

  if (Object.keys(patch).length === 0) {
    const unchanged = loadKitchenWithFloor(branchId, id);
    sendSuccess(res, unchanged ?? null);
    return;
  }

  patch.updatedAt = sql`(datetime('now'))` as unknown as string;
  try {
    db.update(kitchens)
      .set(patch)
      .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
      .run();
  } catch {
    sendError(res, 400, "DUPLICATE_NAME", "A kitchen with this name already exists in this branch.");
    return;
  }
  const updated = loadKitchenWithFloor(branchId, id);
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not reload the kitchen.");
    return;
  }
  audit(
    req,
    branchId,
    "KITCHEN_UPDATED",
    id,
    { name: current.name, floor_id: current.floorId ?? null },
    { name: updated.name, floor_id: updated.floor_id }
  );
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", { branch_id: branchId, kitchen_id: id });
  emitKitchenUpdated({ branch_id: branchId, kitchen_id: id });
  invalidatePosDataCache(branchId);
  sendSuccess(res, updated);
});

const hasUnfinishedKotForKitchen = (kitchenId: number): boolean => {
  const db = getDb();
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(kotBatches)
    .where(and(eq(kotBatches.kitchenId, kitchenId), ne(kotBatches.deliveryStatus, "DELIVERED")))
    .get();
  return Number(row?.c ?? 0) > 0;
};

router.put("/:id/deactivate", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid kitchen id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const option = typeof body.option === "string" ? body.option.trim().toUpperCase() : "";
  if (option !== "REDIRECT" && option !== "DISABLE_ITEMS") {
    sendError(res, 400, "INVALID_BODY", "option must be REDIRECT or DISABLE_ITEMS.");
    return;
  }

  const db = getDb();
  const sqlite = getSqlite();
  const current = db
    .select()
    .from(kitchens)
    .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
    .get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Kitchen not found.");
    return;
  }
  if (current.isMain === 1) {
    sendError(res, 400, "MAIN_KITCHEN_PROTECTED", "The Main Kitchen cannot be deactivated.");
    return;
  }
  if (current.isActive !== 1) {
    sendSuccess(res, loadKitchenWithFloor(branchId, id));
    return;
  }
  if (hasUnfinishedKotForKitchen(id)) {
    sendError(
      res,
      400,
      "KITCHEN_HAS_ACTIVE_KOTS",
      "This kitchen has active KOT batches. Please ensure all active orders are completed before deactivating."
    );
    return;
  }

  const fbRaw = body.fallback_kitchen_id;
  const fbParsed = typeof fbRaw === "number" ? fbRaw : Number.parseInt(String(fbRaw ?? ""), 10);
  if (option === "REDIRECT" && !Number.isInteger(fbParsed)) {
    sendError(res, 400, "FALLBACK_REQUIRED", "fallback_kitchen_id is required when option is REDIRECT.");
    return;
  }
  if (option === "REDIRECT" && fbParsed === id) {
    sendError(res, 400, "INVALID_FALLBACK", "A kitchen cannot redirect to itself.");
    return;
  }

  const chainRaw =
    body.chain_fallbacks && typeof body.chain_fallbacks === "object" && !Array.isArray(body.chain_fallbacks)
      ? (body.chain_fallbacks as Record<string, unknown>)
      : {};

  const chainedRows = db
    .select()
    .from(kitchens)
    .where(and(eq(kitchens.branchId, branchId), eq(kitchens.fallbackKitchenId, id)))
    .all();

  const validateActiveTarget = (kid: number, label: string): boolean => {
    if (kid === id) {
      sendError(res, 400, "INVALID_FALLBACK", `${label} cannot be the kitchen being deactivated.`);
      return false;
    }
    const k = db
      .select()
      .from(kitchens)
      .where(and(eq(kitchens.id, kid), eq(kitchens.branchId, branchId)))
      .get();
    if (!k || k.isActive !== 1) {
      sendError(res, 400, "INVALID_FALLBACK", `${label} must be an active kitchen.`);
      return false;
    }
    return true;
  };

  for (const ch of chainedRows) {
    const picked = chainRaw[String(ch.id)];
    const parsed = typeof picked === "number" ? picked : Number.parseInt(String(picked ?? ""), 10);
    if (!Number.isInteger(parsed)) {
      sendError(res, 400, "CHAIN_FALLBACK_REQUIRED", `Select a new fallback kitchen for "${ch.name}".`);
      return;
    }
    if (!validateActiveTarget(parsed, `Chain target for "${ch.name}"`)) {
      return;
    }
  }

  if (option === "REDIRECT" && !validateActiveTarget(fbParsed, "Fallback kitchen")) {
    return;
  }

  const now = sql`(datetime('now'))` as unknown as string;
  const itemCount = countItemsAssignedToKitchen(branchId, id);

  try {
    sqlite.transaction(() => {
      for (const ch of chainedRows) {
        const picked = chainRaw[String(ch.id)];
        const parsed = typeof picked === "number" ? picked : Number.parseInt(String(picked ?? ""), 10);
        db.update(kitchens)
          .set({ fallbackKitchenId: parsed, updatedAt: now })
          .where(and(eq(kitchens.id, ch.id), eq(kitchens.branchId, branchId)))
          .run();
      }
      db.update(kitchens)
        .set({
          isActive: 0,
          fallbackKitchenId: option === "REDIRECT" ? fbParsed : null,
          updatedAt: now,
        })
        .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
        .run();
      if (option === "DISABLE_ITEMS") {
        db.update(items)
          .set({ isActive: 0, deactivatedWithKitchen: 1, updatedAt: now })
          .where(and(eq(items.branchId, branchId), eq(items.kitchenId, id)))
          .run();
      }
    })();
  } catch (e) {
    console.error("[kitchens/deactivate]", e);
    sendError(res, 500, "UPDATE_FAILED", "Could not deactivate kitchen.");
    return;
  }

  audit(req, branchId, "KITCHEN_DEACTIVATED", id, { isActive: true, option }, { isActive: false, fallback_kitchen_id: option === "REDIRECT" ? fbParsed : null });
  if (option === "REDIRECT") {
    audit(req, branchId, "KITCHEN_FALLBACK_ASSIGNED", id, null, { fallback_kitchen_id: fbParsed });
  }
  if (option === "DISABLE_ITEMS" && itemCount > 0) {
    audit(req, branchId, "ITEMS_DEACTIVATED_WITH_KITCHEN", id, null, { kitchen_id: id, item_count: itemCount });
  }
  if (chainedRows.length > 0) {
    audit(req, branchId, "KITCHEN_CHAIN_FALLBACK_UPDATED", id, null, {
      updated: chainedRows.map((c) => ({ kitchen_id: c.id, new_fallback: chainRaw[String(c.id)] })),
    });
  }
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", { branch_id: branchId, kitchen_id: id });
  emitKitchenUpdated({ branch_id: branchId, kitchen_id: id });
  invalidatePosDataCache(branchId);
  sendSuccess(res, loadKitchenWithFloor(branchId, id));
});

router.put("/:id/reactivate", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid kitchen id.");
    return;
  }
  const db = getDb();
  const sqlite = getSqlite();
  const current = db
    .select()
    .from(kitchens)
    .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
    .get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Kitchen not found.");
    return;
  }
  if (current.isActive === 1) {
    sendSuccess(res, loadKitchenWithFloor(branchId, id));
    return;
  }
  const now = sql`(datetime('now'))` as unknown as string;
  const restored = Number(
    db
      .select({ c: sql<number>`count(*)` })
      .from(items)
      .where(and(eq(items.branchId, branchId), eq(items.kitchenId, id), eq(items.deactivatedWithKitchen, 1)))
      .get()?.c ?? 0
  );
  try {
    sqlite.transaction(() => {
      db.update(kitchens)
        .set({ isActive: 1, fallbackKitchenId: null, updatedAt: now })
        .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
        .run();
      db.update(items)
        .set({ isActive: 1, deactivatedWithKitchen: 0, updatedAt: now })
        .where(and(eq(items.branchId, branchId), eq(items.kitchenId, id), eq(items.deactivatedWithKitchen, 1)))
        .run();
    })();
  } catch (e) {
    console.error("[kitchens/reactivate]", e);
    sendError(res, 500, "UPDATE_FAILED", "Could not reactivate kitchen.");
    return;
  }
  const updated = loadKitchenWithFloor(branchId, id);
  audit(req, branchId, "KITCHEN_REACTIVATED", id, { isActive: false }, { isActive: true });
  if (restored > 0) {
    audit(req, branchId, "ITEMS_RESTORED_WITH_KITCHEN", id, null, { kitchen_id: id, item_count: restored });
  }
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", { branch_id: branchId, kitchen_id: id });
  emitKitchenUpdated({ branch_id: branchId, kitchen_id: id });
  invalidatePosDataCache(branchId);
  sendSuccess(res, updated);
});

router.delete("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid kitchen id.");
    return;
  }
  const db = getDb();
  const current = db
    .select()
    .from(kitchens)
    .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
    .get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Kitchen not found.");
    return;
  }
  const historicalKots = Number(
    db
      .select({ c: sql<number>`count(*)` })
      .from(kotBatches)
      .where(eq(kotBatches.kitchenId, id))
      .get()?.c ?? 0
  );
  if (historicalKots > 0) {
    sendError(
      res,
      400,
      "KITCHEN_HAS_HISTORY",
      "This kitchen has historical KOT records and cannot be permanently deleted. You can deactivate it instead."
    );
    return;
  }
  const assignedItems = countAssignedItems(branchId, id);
  if (assignedItems > 0) {
    sendError(
      res,
      400,
      "KITCHEN_HAS_ITEMS",
      `Please reassign all ${assignedItems} menu items from this kitchen before deleting.`
    );
    return;
  }
  // Detach any kitchen-staff users still pointing at this kitchen before delete.
  db.update(users)
    .set({ kitchenId: null, updatedAt: sql`(datetime('now'))` as unknown as string })
    .where(and(eq(users.branchId, branchId), eq(users.kitchenId, id)))
    .run();
  db.delete(kitchens).where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId))).run();
  audit(req, branchId, "KITCHEN_DELETED", id, current, null);
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", { branch_id: branchId, deleted_kitchen_id: id });
  emitKitchenUpdated({ branch_id: branchId, deleted_kitchen_id: id });
  invalidatePosDataCache(branchId);
  sendSuccess(res, { deleted: true });
});

router.post("/:id/assign-staff", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid kitchen id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const rawIds = Array.isArray(body.user_ids) ? body.user_ids : null;
  if (!rawIds) {
    sendError(res, 400, "INVALID_BODY", "user_ids must be an array of staff ids.");
    return;
  }
  const userIds = [
    ...new Set(
      rawIds
        .map((x) => (typeof x === "number" ? x : Number.parseInt(String(x), 10)))
        .filter((n) => Number.isInteger(n))
    ),
  ];

  const db = getDb();
  const kitchen = db
    .select()
    .from(kitchens)
    .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
    .get();
  if (!kitchen) {
    sendError(res, 404, "NOT_FOUND", "Kitchen not found.");
    return;
  }
  if (kitchen.isActive !== 1) {
    sendError(res, 400, "KITCHEN_INACTIVE", "Cannot assign staff to an inactive kitchen.");
    return;
  }

  // Validate every supplied user_id belongs to the branch and the Kitchen Staff role.
  if (userIds.length > 0) {
    const valid = db
      .select({ id: users.id, kitchenId: users.kitchenId })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(
        and(
          eq(users.branchId, branchId),
          eq(users.isActive, 1),
          eq(roles.roleKey, "KITCHEN_STAFF"),
          inArray(users.id, userIds)
        )
      )
      .all();
    if (valid.length !== userIds.length) {
      sendError(
        res,
        400,
        "INVALID_STAFF",
        "One or more selected users are not active Kitchen Staff in this branch."
      );
      return;
    }
  }

  // Replace assignment: clear users currently on this kitchen who are not in the new list, then set the new list.
  const sqlite = getSqlite();
  const previouslyAssigned = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.branchId, branchId), eq(users.kitchenId, id)))
    .all()
    .map((r) => r.id);

  sqlite.transaction(() => {
    db.update(users)
      .set({ kitchenId: null, updatedAt: sql`(datetime('now'))` as unknown as string })
      .where(and(eq(users.branchId, branchId), eq(users.kitchenId, id)))
      .run();
    if (userIds.length > 0) {
      db.update(users)
        .set({ kitchenId: id, updatedAt: sql`(datetime('now'))` as unknown as string })
        .where(and(eq(users.branchId, branchId), inArray(users.id, userIds)))
        .run();
    }
  })();

  audit(
    req,
    branchId,
    "KITCHEN_STAFF_ASSIGNED",
    id,
    { user_ids: previouslyAssigned },
    { user_ids: userIds }
  );
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", {
    branch_id: branchId,
    kitchen_id: id,
    staff_assigned: userIds,
  });
  emitKitchenUpdated({ branch_id: branchId, kitchen_id: id });
  invalidatePosDataCache(branchId);

  const updated = loadKitchenWithFloor(branchId, id);
  // Return assigned staff list too so the modal can show the new selection without a refetch.
  const assigned = db
    .select({ id: users.id, name: users.name, username: users.username })
    .from(users)
    .where(and(eq(users.branchId, branchId), eq(users.kitchenId, id), eq(users.isActive, 1)))
    .orderBy(asc(users.name))
    .all();
  sendSuccess(res, { kitchen: updated, assigned_staff: assigned });
});

router.get("/:id/staff", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid kitchen id.");
    return;
  }
  const db = getDb();
  const kitchen = db
    .select({ id: kitchens.id })
    .from(kitchens)
    .where(and(eq(kitchens.id, id), eq(kitchens.branchId, branchId)))
    .get();
  if (!kitchen) {
    sendError(res, 404, "NOT_FOUND", "Kitchen not found.");
    return;
  }
  // Return ALL active kitchen-staff users in this branch with their current kitchen
  // assignment so the modal can pre-tick already-assigned ones and warn about moves.
  const eligible = db
    .select({
      id: users.id,
      name: users.name,
      username: users.username,
      kitchen_id: users.kitchenId,
    })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(and(eq(users.branchId, branchId), eq(users.isActive, 1), eq(roles.roleKey, "KITCHEN_STAFF")))
    .orderBy(asc(users.name))
    .all();
  const otherKitchens = db
    .select({ id: kitchens.id, name: kitchens.name })
    .from(kitchens)
    .where(and(eq(kitchens.branchId, branchId), isNotNull(kitchens.id)))
    .all();
  const kitchenNameById = new Map(otherKitchens.map((k) => [k.id, k.name]));
  sendSuccess(res, {
    staff: eligible.map((u) => ({
      ...u,
      current_kitchen_name: u.kitchen_id != null ? kitchenNameById.get(u.kitchen_id) ?? null : null,
    })),
  });
});

export const kitchensRouter = router;
