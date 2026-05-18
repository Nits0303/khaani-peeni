import { Router } from "express";
import { and, asc, eq, inArray, isNotNull, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { getDb, getSqlite } from "../db";
import {
  floors,
  kitchens,
  kotBatchItems,
  kotBatches,
  kotItemRedistributions,
  mergedTableMembers,
  mergedTables,
  orderItemModifiers,
  orderItems,
  orders,
  outletConfig,
  receipts,
  restaurantTables,
} from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { outletLocalDateString } from "../lib/outlet-time";
import {
  emitAllItemsCooked,
  emitFoodReadyAtPass,
  emitKotItemCooked,
  emitKotRedistributed,
} from "../lib/order-events";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";

const router = Router();

const GRID_ACTIVE_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED"] as const;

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

/** Effective display kitchen for a kot_batch_item row. */
const effectiveKitchenId = (batchKitchenId: number | null, currentKitchenId: number | null): number | null =>
  currentKitchenId ?? batchKitchenId;

const resolveTableName = (db: ReturnType<typeof getDb>, orderRow: typeof orders.$inferSelect): string | null => {
  const activeMerge = db
    .select({ id: mergedTables.id })
    .from(mergedTables)
    .where(and(eq(mergedTables.orderId, orderRow.id), eq(mergedTables.isActive, 1)))
    .get();
  if (activeMerge) {
    const memberNames = db
      .select({ name: restaurantTables.name })
      .from(mergedTableMembers)
      .innerJoin(restaurantTables, eq(mergedTableMembers.tableId, restaurantTables.id))
      .where(eq(mergedTableMembers.mergeId, activeMerge.id))
      .orderBy(asc(mergedTableMembers.id))
      .all();
    if (memberNames.length > 0) {
      return memberNames.map((r) => r.name).join(" + ");
    }
  }
  if (orderRow.tableId == null) {
    return null;
  }
  return (
    db
      .select({ name: restaurantTables.name })
      .from(restaurantTables)
      .where(eq(restaurantTables.id, orderRow.tableId))
      .get()?.name ?? null
  );
};

/** Floor name for the table(s) on a dine-in order (merged tables may span multiple floors). */
const resolveTableFloorName = (db: ReturnType<typeof getDb>, orderRow: typeof orders.$inferSelect): string | null => {
  const activeMerge = db
    .select({ id: mergedTables.id })
    .from(mergedTables)
    .where(and(eq(mergedTables.orderId, orderRow.id), eq(mergedTables.isActive, 1)))
    .get();
  if (activeMerge) {
    const floorNames = db
      .select({ name: floors.name })
      .from(mergedTableMembers)
      .innerJoin(restaurantTables, eq(mergedTableMembers.tableId, restaurantTables.id))
      .innerJoin(floors, eq(restaurantTables.floorId, floors.id))
      .where(eq(mergedTableMembers.mergeId, activeMerge.id))
      .all()
      .map((r) => r.name)
      .filter((n, i, arr) => arr.indexOf(n) === i);
    return floorNames.length > 0 ? floorNames.join(" + ") : null;
  }
  if (orderRow.tableId == null) {
    return null;
  }
  return (
    db
      .select({ name: floors.name })
      .from(restaurantTables)
      .innerJoin(floors, eq(restaurantTables.floorId, floors.id))
      .where(eq(restaurantTables.id, orderRow.tableId))
      .get()?.name ?? null
  );
};

type PendingLine = {
  kot_batch_item_id: number;
  order_item_id: number;
  order_id: number;
  kot_batch_id: number;
  kitchen_id: number;
  item_name: string;
  variant_name: string;
  quantity: number;
  kitchen_note: string | null;
  is_cancelled_line: boolean;
  cooked_at: string | null;
  sent_at: string;
  order_type: string;
  order_status: string;
  table_id: number | null;
  table_name: string | null;
  floor_name: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  token_number: number | null;
  kitchen_started_at: string | null;
  kot_number: number;
  modifiers: { name: string; quantity: number }[];
};

const buildPendingLines = (
  db: ReturnType<typeof getDb>,
  branchId: string,
  serviceDate: string,
  kitchenIdFilter: number | null,
  includeCooked: boolean
): PendingLine[] => {
  const noActiveReceipt = notExists(
    db.select({ id: receipts.id }).from(receipts).where(and(eq(receipts.orderId, orders.id), isNull(receipts.voidedAt)))
  );

  const baseConds = [
    eq(orders.branchId, branchId),
    eq(orders.serviceDate, serviceDate),
    inArray(orders.status, [...GRID_ACTIVE_STATUSES] as unknown as string[]),
    noActiveReceipt,
    ne(kotBatches.deliveryStatus, "VOID"),
    eq(kotBatches.isCancellation, 0),
  ];
  if (!includeCooked) {
    baseConds.push(isNull(kotBatchItems.cookedAt));
  }

  const rows = db
    .select({
      kbi: kotBatchItems,
      batch: kotBatches,
      order: orders,
      oi: orderItems,
    })
    .from(kotBatchItems)
    .innerJoin(kotBatches, eq(kotBatchItems.kotBatchId, kotBatches.id))
    .innerJoin(orders, eq(kotBatches.orderId, orders.id))
    .innerJoin(orderItems, eq(kotBatchItems.orderItemId, orderItems.id))
    .where(and(...baseConds))
    .orderBy(asc(kotBatches.sentAt), asc(kotBatches.id), asc(kotBatchItems.id))
    .all();

  const batchesByOrder = new Map<number, typeof kotBatches.$inferSelect[]>();
  for (const r of rows) {
    const list = batchesByOrder.get(r.order.id) ?? [];
    if (!list.some((b) => b.id === r.batch.id)) {
      list.push(r.batch);
    }
    batchesByOrder.set(r.order.id, list);
  }
  for (const list of batchesByOrder.values()) {
    list.sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.id - b.id);
  }

  const out: PendingLine[] = [];
  for (const r of rows) {
    const effKid = effectiveKitchenId(r.batch.kitchenId ?? null, r.kbi.currentKitchenId ?? null);
    if (effKid == null) {
      continue;
    }
    if (kitchenIdFilter != null && effKid !== kitchenIdFilter) {
      continue;
    }
    const mods = db
      .select()
      .from(orderItemModifiers)
      .where(eq(orderItemModifiers.orderItemId, r.oi.id))
      .all();
    const orderBatches = batchesByOrder.get(r.order.id) ?? [];
    const kot_number = orderBatches.findIndex((b) => b.id === r.batch.id) + 1;
    const tableName = resolveTableName(db, r.order);
    const floorName = resolveTableFloorName(db, r.order);
    out.push({
      kot_batch_item_id: r.kbi.id,
      order_item_id: r.oi.id,
      order_id: r.order.id,
      kot_batch_id: r.batch.id,
      kitchen_id: effKid,
      item_name: r.oi.isLoyaltyReward === 1 ? `${r.oi.itemNameSnapshot} (Loyalty)` : r.oi.itemNameSnapshot,
      variant_name: r.oi.variantNameSnapshot,
      quantity: r.oi.quantity,
      kitchen_note: r.oi.notes,
      is_cancelled_line: Boolean(r.oi.isCancelled),
      cooked_at: r.kbi.cookedAt ?? null,
      sent_at: r.batch.sentAt,
      order_type: r.order.orderType,
      order_status: r.order.status,
      table_id: r.order.tableId,
      table_name: tableName,
      floor_name: floorName,
      customer_name: r.order.customerName,
      customer_phone: r.order.customerPhone,
      token_number: r.order.tokenNumber,
      kitchen_started_at: r.batch.kitchenStartedAt ?? null,
      kot_number,
      modifiers: mods.map((m) => ({ name: m.modifierNameSnapshot, quantity: m.quantity })),
    });
  }
  return out;
};

/** Group flat pending lines into kitchen → table groups for the Kitchen Display. */
const groupPendingForDisplay = (
  db: ReturnType<typeof getDb>,
  branchId: string,
  lines: PendingLine[]
) => {
  const kitchenMap = new Map<
    number,
    {
      kitchen_id: number;
      kitchen_name: string;
      floor_name: string | null;
      is_active: boolean;
      pending_count: number;
      tables: Map<
        string,
        {
          table_key: string;
          table_label: string;
          floor_name: string | null;
          order_id: number;
          order_type: string;
          sent_at: string;
          items: PendingLine[];
        }
      >;
    }
  >();

  for (const line of lines) {
    let kEntry = kitchenMap.get(line.kitchen_id);
    if (!kEntry) {
      const kRow = db
        .select({ k: kitchens, floorName: floors.name })
        .from(kitchens)
        .leftJoin(floors, eq(kitchens.floorId, floors.id))
        .where(and(eq(kitchens.id, line.kitchen_id), eq(kitchens.branchId, branchId)))
        .get();
      kEntry = {
        kitchen_id: line.kitchen_id,
        kitchen_name: kRow?.k.name ?? `Kitchen #${line.kitchen_id}`,
        floor_name: kRow?.floorName ?? null,
        is_active: (kRow?.k.isActive ?? 1) === 1,
        pending_count: 0,
        tables: new Map(),
      };
      kitchenMap.set(line.kitchen_id, kEntry);
    }
    kEntry.pending_count += line.cooked_at ? 0 : 1;
    const tableKey =
      line.order_type === "DINE_IN"
        ? `table-${line.table_id ?? line.order_id}`
        : `order-${line.order_id}`;
    const tableLabel =
      line.order_type === "DINE_IN"
        ? line.table_name ?? "Table"
        : line.customer_name?.trim() || line.customer_phone || `Order #${line.order_id}`;
    let tEntry = kEntry.tables.get(tableKey);
    if (!tEntry) {
      tEntry = {
        table_key: tableKey,
        table_label: tableLabel,
        floor_name: line.floor_name,
        order_id: line.order_id,
        order_type: line.order_type,
        sent_at: line.sent_at,
        items: [],
      };
      kEntry.tables.set(tableKey, tEntry);
    }
    tEntry.items.push(line);
  }

  return [...kitchenMap.values()].map((k) => ({
    kitchen_id: k.kitchen_id,
    kitchen_name: k.kitchen_name,
    floor_name: k.floor_name,
    is_active: k.is_active,
    pending_count: k.pending_count,
    tables: [...k.tables.values()].map((t) => ({
      ...t,
      items: t.items.map((it) => ({
        kot_batch_item_id: it.kot_batch_item_id,
        order_item_id: it.order_item_id,
        item_name: it.item_name,
        variant_name: it.variant_name,
        quantity: it.quantity,
        kitchen_note: it.kitchen_note,
        is_cancelled_line: it.is_cancelled_line,
        cooked_at: it.cooked_at,
        modifiers: it.modifiers,
      })),
    })),
  }));
};

router.get("/pending", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const outlet = getDb().select().from(outletConfig).limit(1).get();
  const serviceDate =
    typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : outletLocalDateString(outlet?.timezone ?? "UTC");
  const kidRaw = req.query.kitchen_id;
  const kitchenIdFilter =
    typeof kidRaw === "string" && kidRaw !== ""
      ? Number.parseInt(kidRaw, 10)
      : typeof kidRaw === "number"
        ? kidRaw
        : null;

  const includeCooked =
    req.query.include_cooked === "true" ||
    req.query.include_cooked === "1" ||
    req.query.include_cooked === "yes";

  const db = getDb();
  const lines = buildPendingLines(db, branchId, serviceDate, kitchenIdFilter, includeCooked);
  const kitchensGrouped = groupPendingForDisplay(db, branchId, lines);
  sendSuccess(res, { kitchens: kitchensGrouped, service_date: serviceDate });
});

router.post("/redistribute-item", (req, res) => {
  if (!checkPermission(req, res, "CAN_REDISTRIBUTE_KOT")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const userId = getUserId(req);
  if (userId == null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const kbiId =
    typeof body.kot_batch_item_id === "number"
      ? body.kot_batch_item_id
      : Number.parseInt(String(body.kot_batch_item_id ?? ""), 10);
  const toKid =
    typeof body.to_kitchen_id === "number"
      ? body.to_kitchen_id
      : Number.parseInt(String(body.to_kitchen_id ?? ""), 10);
  if (!Number.isInteger(kbiId) || !Number.isInteger(toKid)) {
    sendError(res, 400, "INVALID_BODY", "kot_batch_item_id and to_kitchen_id are required.");
    return;
  }

  const db = getDb();
  const row = db
    .select({
      kbi: kotBatchItems,
      batch: kotBatches,
      order: orders,
      oi: orderItems,
    })
    .from(kotBatchItems)
    .innerJoin(kotBatches, eq(kotBatchItems.kotBatchId, kotBatches.id))
    .innerJoin(orders, eq(kotBatches.orderId, orders.id))
    .innerJoin(orderItems, eq(kotBatchItems.orderItemId, orderItems.id))
    .where(and(eq(kotBatchItems.id, kbiId), eq(orders.branchId, branchId)))
    .get();
  if (!row) {
    sendError(res, 404, "NOT_FOUND", "KOT batch item not found.");
    return;
  }
  if (row.kbi.cookedAt) {
    sendError(res, 400, "ALREADY_COOKED", "Cannot redistribute a cooked item.");
    return;
  }
  const targetKitchen = db
    .select({ id: kitchens.id })
    .from(kitchens)
    .where(and(eq(kitchens.id, toKid), eq(kitchens.branchId, branchId)))
    .get();
  if (!targetKitchen) {
    sendError(res, 400, "INVALID_KITCHEN", "Target kitchen not found for this branch.");
    return;
  }

  const fromKid = effectiveKitchenId(row.batch.kitchenId ?? null, row.kbi.currentKitchenId ?? null);
  if (fromKid === toKid) {
    sendSuccess(res, { ok: true });
    return;
  }

  const now = new Date().toISOString();
  const sqlite = getSqlite();
  sqlite.transaction(() => {
    if (row.batch.originalKitchenId == null && row.batch.kitchenId != null) {
      db.update(kotBatches)
        .set({ originalKitchenId: row.batch.kitchenId })
        .where(eq(kotBatches.id, row.batch.id))
        .run();
    }
    db.update(kotBatchItems)
      .set({ currentKitchenId: toKid })
      .where(eq(kotBatchItems.id, kbiId))
      .run();
    db.insert(kotItemRedistributions)
      .values({
        kotBatchItemId: kbiId,
        fromKitchenId: fromKid ?? row.batch.kitchenId ?? toKid,
        toKitchenId: toKid,
        redistributedBy: userId,
        redistributedAt: now,
        branchId,
      })
      .run();

    if (fromKid != null) {
      const remaining = db
        .select({ id: kotBatchItems.id })
        .from(kotBatchItems)
        .where(
          and(
            eq(kotBatchItems.kotBatchId, row.batch.id),
            isNull(kotBatchItems.cookedAt),
            or(isNull(kotBatchItems.currentKitchenId), eq(kotBatchItems.currentKitchenId, fromKid))
          )
        )
        .all();
      const stillAtSource = remaining.filter((r) => {
        const link = db.select().from(kotBatchItems).where(eq(kotBatchItems.id, r.id)).get();
        if (!link) return false;
        const eff = effectiveKitchenId(row.batch.kitchenId ?? null, link.currentKitchenId ?? null);
        return eff === fromKid;
      });
      if (stillAtSource.length === 0) {
        db.update(kotBatches).set({ deliveryStatus: "VOID" }).where(eq(kotBatches.id, row.batch.id)).run();
      }
    }
  })();

  const itemName = row.oi.itemNameSnapshot;
  recordSyncEventFromRequest(req, "KOT_REDISTRIBUTED", {
    branch_id: branchId,
    kot_batch_item_id: kbiId,
    from_kitchen_id: fromKid,
    to_kitchen_id: toKid,
    order_id: row.order.id,
    item_name: itemName,
  });
  emitKotRedistributed({
    branch_id: branchId,
    kot_batch_item_id: kbiId,
    from_kitchen_id: fromKid,
    to_kitchen_id: toKid,
    order_id: row.order.id,
    item_name: itemName,
  });
  sendSuccess(res, { ok: true });
});

router.put("/items/:kotBatchItemId/mark-cooked", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const kbiId = Number.parseInt(req.params.kotBatchItemId, 10);
  if (!Number.isInteger(kbiId)) {
    sendError(res, 400, "INVALID_ID", "Invalid kot batch item id.");
    return;
  }

  const db = getDb();
  const row = db
    .select({
      kbi: kotBatchItems,
      batch: kotBatches,
      order: orders,
      oi: orderItems,
    })
    .from(kotBatchItems)
    .innerJoin(kotBatches, eq(kotBatchItems.kotBatchId, kotBatches.id))
    .innerJoin(orders, eq(kotBatches.orderId, orders.id))
    .innerJoin(orderItems, eq(kotBatchItems.orderItemId, orderItems.id))
    .where(and(eq(kotBatchItems.id, kbiId), eq(orders.branchId, branchId)))
    .get();
  if (!row) {
    sendError(res, 404, "NOT_FOUND", "KOT batch item not found.");
    return;
  }
  if (row.kbi.cookedAt) {
    sendSuccess(res, {
      kot_batch_item_id: kbiId,
      cooked_at: row.kbi.cookedAt,
      kitchen_id: effectiveKitchenId(row.batch.kitchenId ?? null, row.kbi.currentKitchenId ?? null),
    });
    return;
  }

  const now = new Date().toISOString();
  db.update(kotBatchItems).set({ cookedAt: now }).where(eq(kotBatchItems.id, kbiId)).run();
  if (!row.oi.foodReadyNotifiedAt) {
    db.update(orderItems).set({ foodReadyNotifiedAt: now }).where(eq(orderItems.id, row.oi.id)).run();
  }
  if (!row.order.foodReadyNotifiedAt) {
    db.update(orders).set({ foodReadyNotifiedAt: now, updatedAt: now }).where(eq(orders.id, row.order.id)).run();
  }

  const kitchenId = effectiveKitchenId(row.batch.kitchenId ?? null, row.kbi.currentKitchenId ?? null);
  const tableName = resolveTableName(db, row.order);
  recordSyncEventFromRequest(req, "KOT_ITEM_COOKED", {
    branch_id: branchId,
    kot_batch_item_id: kbiId,
    kitchen_id: kitchenId,
    order_id: row.order.id,
    order_item_id: row.oi.id,
  });
  emitKotItemCooked({
    branch_id: branchId,
    kot_batch_item_id: kbiId,
    kitchen_id: kitchenId,
    order_id: row.order.id,
  });
  emitFoodReadyAtPass({
    branch_id: branchId,
    order_id: row.order.id,
    order_type: row.order.orderType,
    table_name: tableName,
    customer_name: row.order.customerName,
    token_number: row.order.tokenNumber,
    order_item_id: row.oi.id,
  });

  const pending = db
    .select({ id: kotBatchItems.id })
    .from(kotBatchItems)
    .innerJoin(kotBatches, eq(kotBatchItems.kotBatchId, kotBatches.id))
    .innerJoin(orders, eq(kotBatches.orderId, orders.id))
    .where(
      and(
        eq(orders.id, row.order.id),
        ne(kotBatches.deliveryStatus, "VOID"),
        eq(kotBatches.isCancellation, 0),
        isNull(kotBatchItems.cookedAt)
      )
    )
    .all();
  if (pending.length === 0) {
    recordSyncEventFromRequest(req, "ALL_ITEMS_COOKED", {
      branch_id: branchId,
      order_id: row.order.id,
      table_id: row.order.tableId,
    });
    emitAllItemsCooked({
      branch_id: branchId,
      order_id: row.order.id,
      table_id: row.order.tableId,
    });
  }

  sendSuccess(res, { kot_batch_item_id: kbiId, cooked_at: now, kitchen_id: kitchenId });
});

router.put("/items/:kotBatchItemId/unmark-cooked", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const kbiId = Number.parseInt(req.params.kotBatchItemId, 10);
  if (!Number.isInteger(kbiId)) {
    sendError(res, 400, "INVALID_ID", "Invalid kot batch item id.");
    return;
  }

  const db = getDb();
  const row = db
    .select({
      kbi: kotBatchItems,
      batch: kotBatches,
      order: orders,
      oi: orderItems,
    })
    .from(kotBatchItems)
    .innerJoin(kotBatches, eq(kotBatchItems.kotBatchId, kotBatches.id))
    .innerJoin(orders, eq(kotBatches.orderId, orders.id))
    .innerJoin(orderItems, eq(kotBatchItems.orderItemId, orderItems.id))
    .where(and(eq(kotBatchItems.id, kbiId), eq(orders.branchId, branchId)))
    .get();
  if (!row) {
    sendError(res, 404, "NOT_FOUND", "KOT batch item not found.");
    return;
  }
  if (!row.kbi.cookedAt) {
    sendSuccess(res, { kot_batch_item_id: kbiId, cooked_at: null });
    return;
  }

  db.update(kotBatchItems).set({ cookedAt: null }).where(eq(kotBatchItems.id, kbiId)).run();
  db.update(orderItems).set({ foodReadyNotifiedAt: null }).where(eq(orderItems.id, row.oi.id)).run();

  const stillCooked = db
    .select({ id: orderItems.id })
    .from(orderItems)
    .where(and(eq(orderItems.orderId, row.order.id), isNotNull(orderItems.foodReadyNotifiedAt)))
    .all();
  if (stillCooked.length === 0) {
    db.update(orders).set({ foodReadyNotifiedAt: null, updatedAt: sql`(datetime('now'))` }).where(eq(orders.id, row.order.id)).run();
  }

  const kitchenId = effectiveKitchenId(row.batch.kitchenId ?? null, row.kbi.currentKitchenId ?? null);
  recordSyncEventFromRequest(req, "KOT_ITEM_COOKED", {
    branch_id: branchId,
    kot_batch_item_id: kbiId,
    kitchen_id: kitchenId,
    order_id: row.order.id,
    order_item_id: row.oi.id,
    unmarked: true,
  });
  emitKotItemCooked({
    branch_id: branchId,
    kot_batch_item_id: kbiId,
    kitchen_id: kitchenId,
    order_id: row.order.id,
    unmarked: true,
  });

  sendSuccess(res, { kot_batch_item_id: kbiId, cooked_at: null, kitchen_id: kitchenId });
});

export const kotRouter = router;
