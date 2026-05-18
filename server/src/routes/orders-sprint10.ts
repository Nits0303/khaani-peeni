import { randomUUID } from "node:crypto";
import type { Request, Router } from "express";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { getDb, runSqliteExclusiveTransaction } from "../db";
import {
  banquetBookings,
  customers,
  items,
  kitchenConfig,
  kitchens,
  kotBatchItems,
  kotBatches,
  loyaltyConfig,
  loyaltyDealItems,
  loyaltyDeals,
  modifiers,
  orderItemModifiers,
  orderItems,
  orders,
  promoRules,
  receipts,
  restaurantTables,
  stationGroupMembers,
  stationGroups,
  users,
  variants,
} from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { resolveKotTargetKitchenId, type KitchenRow } from "../lib/kitchen-routing";
import { routingModeToLegacy } from "../lib/kitchen-routing-mode-map";
import { buildKotSocketPayload } from "../lib/kot-payload";
import {
  pickLeastLoadedKitchen,
  resolveStationGroupKitchen,
  type StationGroupDeferLeastLoaded,
} from "../lib/station-group-routing";
import { orderHasPersistedLines } from "../lib/order-has-persisted-lines";
import { emitItemAdded, emitKotSent, emitOrderStatusChanged } from "../lib/order-events";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { emitToAll, emitToBranch, emitToUser, isKotDeliveryLikelyOk } from "../socket/socket-registry";

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

/** Thrown inside KOT exclusive transactions; mapped to HTTP errors after rollback. */
class KotRoutingError extends Error {
  constructor(
    readonly code: string,
    readonly message: string,
    readonly status = 400
  ) {
    super(message);
    this.name = "KotRoutingError";
  }
}

const branchIdsEqual = (a: unknown, b: unknown): boolean => {
  if (a == null || b == null) return false;
  const norm = (v: unknown): string => String(v).replace(/\.0$/, "").trim();
  return norm(a) === norm(b);
};

const mapOrderItem = (db: ReturnType<typeof getDb>, row: typeof orderItems.$inferSelect) => {
  const mods = db
    .select()
    .from(orderItemModifiers)
    .where(eq(orderItemModifiers.orderItemId, row.id))
    .orderBy(asc(orderItemModifiers.id))
    .all();
  return {
    id: row.id,
    variant_id: row.variantId,
    item_name_snapshot: row.itemNameSnapshot,
    variant_name_snapshot: row.variantNameSnapshot,
    price_snapshot: row.priceSnapshot,
    is_taxable_snapshot: Boolean(row.isTaxableSnapshot),
    quantity: row.quantity,
    notes: row.notes,
    kot_sent_at: row.kotSentAt,
    is_cancelled: Boolean(row.isCancelled),
    food_ready_notified_at: row.foodReadyNotifiedAt ?? null,
    is_loyalty_reward: row.isLoyaltyReward === 1,
    loyalty_gst_base_price: row.loyaltyGstBasePrice ?? 0,
    modifiers: mods.map((m) => ({
      id: m.id,
      modifier_id: m.modifierId,
      modifier_name_snapshot: m.modifierNameSnapshot,
      price_snapshot: m.priceSnapshot,
      quantity: m.quantity,
    })),
  };
};

export const registerOrdersSprint10Routes = (router: Router): void => {
  router.get("/:id", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_ORDERS")) {
      return;
    }
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }
    const db = getDb();
    const orderRow = db.select().from(orders).where(eq(orders.id, id)).get();
    if (!orderRow) {
      sendError(res, 404, "NOT_FOUND", "Order not found.");
      return;
    }
    const table =
      orderRow.tableId !== null
        ? db.select().from(restaurantTables).where(eq(restaurantTables.id, orderRow.tableId)).get()
        : null;
    const ois = db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, id))
      .orderBy(asc(orderItems.id))
      .all();
    const itemsOut = ois.map((r) => mapOrderItem(db, r));

    const batches = db.select().from(kotBatches).where(eq(kotBatches.orderId, id)).orderBy(asc(kotBatches.sentAt)).all();
    const kot_batches = batches.map((b) => {
      const links = db
        .select({ orderItemId: kotBatchItems.orderItemId })
        .from(kotBatchItems)
        .where(eq(kotBatchItems.kotBatchId, b.id))
        .all();
      return {
        id: b.id,
        sent_at: b.sentAt,
        delivery_status: b.deliveryStatus,
        retry_count: b.retryCount,
        kot_event_id: b.kotEventId,
        is_cancellation: Boolean(b.isCancellation),
        order_item_ids: links.map((l) => l.orderItemId),
      };
    });

    const paymentStatus =
      orderRow.orderType === "DELIVERY"
        ? (db.select({ paymentStatus: receipts.paymentStatus }).from(receipts).where(eq(receipts.orderId, id)).get()?.paymentStatus ??
          "NOT_PAID")
        : null;

    const creator = db.select({ name: users.name }).from(users).where(eq(users.id, orderRow.createdBy)).get();
    const canceller =
      orderRow.cancelledBy !== null
        ? db.select({ name: users.name }).from(users).where(eq(users.id, orderRow.cancelledBy)).get()
        : null;
    const receiptRow = db
      .select()
      .from(receipts)
      .where(and(eq(receipts.orderId, id), isNull(receipts.voidedAt)))
      .get();

    const banquetBookingStatus =
      orderRow.banquetBookingId != null
        ? db
            .select({ status: banquetBookings.status })
            .from(banquetBookings)
            .where(eq(banquetBookings.id, orderRow.banquetBookingId))
            .get()?.status ?? null
        : null;

    const timeline: { type: string; at: string; title: string; detail: string | null }[] = [];
    if (orderHasPersistedLines(db, id)) {
      timeline.push({ type: "created", at: orderRow.createdAt, title: "Order created", detail: null });
    }
    for (const b of batches) {
      const links = db
        .select({ orderItemId: kotBatchItems.orderItemId })
        .from(kotBatchItems)
        .where(eq(kotBatchItems.kotBatchId, b.id))
        .all();
      const noteParts: string[] = [];
      for (const l of links) {
        const it = db.select({ notes: orderItems.notes }).from(orderItems).where(eq(orderItems.id, l.orderItemId)).get();
        const n = it?.notes?.trim();
        if (n) {
          noteParts.push(n);
        }
      }
      const detail = noteParts.length > 0 ? [...new Set(noteParts)].join("; ") : null;
      timeline.push({
        type: b.isCancellation ? "kot_cancellation" : "kot_sent",
        at: b.sentAt,
        title: b.isCancellation ? "Cancellation sent to kitchen" : "KOT batch sent",
        detail,
      });
    }
    if (orderRow.completedAt) {
      timeline.push({ type: "completed", at: orderRow.completedAt, title: "Order marked complete", detail: null });
    }
    if (receiptRow) {
      timeline.push({
        type: "billed",
        at: receiptRow.billedAt,
        title: "Receipt generated",
        detail: receiptRow.receiptNumber ?? null,
      });
    }
    if (orderRow.cancelledAt) {
      timeline.push({
        type: "cancelled",
        at: orderRow.cancelledAt,
        title: "Order cancelled",
        detail: orderRow.cancelReason ?? null,
      });
    }
    timeline.sort((a, b) => a.at.localeCompare(b.at));

    sendSuccess(res, {
      order: {
        id: orderRow.id,
        order_type: orderRow.orderType,
        status: orderRow.status,
        table_id: orderRow.tableId,
        customer_id: orderRow.customerId,
        customer_name: orderRow.customerName,
        customer_phone: orderRow.customerPhone,
        delivery_address: orderRow.deliveryAddress,
        delivery_person: orderRow.deliveryPerson,
        token_number: orderRow.tokenNumber,
        tax_calc_mode_snapshot: orderRow.taxCalcModeSnapshot,
        created_by: orderRow.createdBy,
        created_by_name: creator?.name ?? null,
        created_at: orderRow.createdAt,
        completed_at: orderRow.completedAt,
        food_ready_notified_at: orderRow.foodReadyNotifiedAt ?? null,
        cancelled_at: orderRow.cancelledAt,
        cancelled_by: orderRow.cancelledBy,
        cancelled_by_name: canceller?.name ?? null,
        cancel_reason: orderRow.cancelReason,
        service_date: orderRow.serviceDate,
        branch_id: orderRow.branchId,
        banquet_booking_id: orderRow.banquetBookingId ?? null,
        banquet_booking_status: banquetBookingStatus,
        loyalty_deal_id: orderRow.loyaltyDealId ?? null,
        applied_promo_id: orderRow.appliedPromoId ?? null,
      },
      table: table
        ? { id: table.id, name: table.name, seats: table.seats, is_active: Boolean(table.isActive) }
        : null,
      order_items: itemsOut,
      kot_batches,
      payment_status: paymentStatus,
      receipt: receiptRow
        ? {
            id: receiptRow.id,
            receipt_number: receiptRow.receiptNumber,
            billed_at: receiptRow.billedAt,
            total_amount: receiptRow.totalAmount,
          }
        : null,
      timeline,
    });
  });

  router.post("/:id/items", (req, res) => {
    if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }
    const userId = getUserId(req);
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const itemsRaw = body.items;
    if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
      sendError(res, 400, "INVALID_BODY", "Expected items: non-empty array.");
      return;
    }

    const db = getDb();
    const orderRow = db.select().from(orders).where(eq(orders.id, orderId)).get();
    if (!orderRow) {
      sendError(res, 404, "NOT_FOUND", "Order not found.");
      return;
    }

    type LineIn = {
      variant_id: number;
      quantity: number;
      notes: string | null;
      modifiers: { modifier_id: number; quantity: number }[];
    };

    const lines: LineIn[] = [];
    for (const raw of itemsRaw) {
      if (!raw || typeof raw !== "object") {
        sendError(res, 400, "INVALID_BODY", "Invalid item row.");
        return;
      }
      const o = raw as Record<string, unknown>;
      const variantId = typeof o.variant_id === "number" ? o.variant_id : Number.parseInt(String(o.variant_id), 10);
      const qty = typeof o.quantity === "number" ? o.quantity : Number.parseInt(String(o.quantity), 10);
      const notes = typeof o.notes === "string" ? o.notes.trim() || null : null;
      const modsRaw = Array.isArray(o.modifiers) ? o.modifiers : [];
      if (!Number.isInteger(variantId) || !Number.isInteger(qty) || qty < 1) {
        sendError(res, 400, "INVALID_BODY", "Each item needs variant_id and quantity >= 1.");
        return;
      }
      const mods: { modifier_id: number; quantity: number }[] = [];
      for (const m of modsRaw) {
        if (!m || typeof m !== "object") {
          sendError(res, 400, "INVALID_BODY", "Invalid modifier.");
          return;
        }
        const mr = m as Record<string, unknown>;
        const mid = typeof mr.modifier_id === "number" ? mr.modifier_id : Number.parseInt(String(mr.modifier_id), 10);
        const mq =
          typeof mr.quantity === "number" ? mr.quantity : Number.parseInt(String(mr.quantity ?? 1), 10);
        if (!Number.isInteger(mid) || !Number.isInteger(mq) || mq < 1) {
          sendError(res, 400, "INVALID_BODY", "Invalid modifier row.");
          return;
        }
        mods.push({ modifier_id: mid, quantity: mq });
      }
      lines.push({ variant_id: variantId, quantity: qty, notes, modifiers: mods });
    }

    try {
      const createdIds = db.transaction((tx) => {
        const ids: number[] = [];
        for (const line of lines) {
          const v = tx.select().from(variants).where(eq(variants.id, line.variant_id)).get();
          if (!v || !v.isActive) {
            throw new Error("VARIANT_UNAVAILABLE");
          }
          const itemRow = tx.select().from(items).where(eq(items.id, v.itemId)).get();
          if (!itemRow || !itemRow.isActive) {
            throw new Error("ITEM_UNAVAILABLE");
          }
          const ins = tx
            .insert(orderItems)
            .values({
              orderId,
              variantId: line.variant_id,
              itemNameSnapshot: itemRow.name,
              variantNameSnapshot: v.name,
              priceSnapshot: v.price,
              isTaxableSnapshot: itemRow.isTaxable ? 1 : 0,
              quantity: line.quantity,
              notes: line.notes,
              kotSentAt: null,
              isCancelled: 0,
            })
            .returning()
            .get();
          if (!ins) {
            throw new Error("INSERT_FAILED");
          }
          for (const mod of line.modifiers) {
            const mrow = tx.select().from(modifiers).where(eq(modifiers.id, mod.modifier_id)).get();
            if (!mrow || !mrow.isActive || mrow.itemId !== v.itemId) {
              throw new Error("MODIFIER_UNAVAILABLE");
            }
            tx
              .insert(orderItemModifiers)
              .values({
                orderItemId: ins.id,
                modifierId: mod.modifier_id,
                modifierNameSnapshot: mrow.name,
                priceSnapshot: mrow.price,
                quantity: mod.quantity,
              })
              .run();
          }
          ids.push(ins.id);
        }
        return ids;
      });
      const order_items = createdIds
        .map((cid) => {
          const r = db.select().from(orderItems).where(eq(orderItems.id, cid)).get();
          return r ? mapOrderItem(db, r) : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      recordSyncEventFromRequest(req, "ITEM_ADDED", {
        order_id: orderId,
        order_item_ids: createdIds,
      });
      emitItemAdded({ order_id: orderId, order_item_ids: createdIds });
      sendSuccess(res, {
        order_item_ids: createdIds,
        order_items,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg.includes("UNAVAILABLE") || msg.includes("INSERT")) {
        sendError(res, 400, "ITEMS_UNAVAILABLE", "One or more items are no longer available. Please review your order.");
        return;
      }
      console.error("[orders/items]", e);
      sendError(res, 500, "TRANSACTION_FAILED", "Could not save order lines.");
    }
  });

  router.put("/:id/items/:itemId", (req, res) => {
    if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    const itemId = Number.parseInt(req.params.itemId, 10);
    if (!Number.isInteger(orderId) || !Number.isInteger(itemId)) {
      sendError(res, 400, "INVALID_ID", "Invalid id.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const db = getDb();
    const row = db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.id, itemId), eq(orderItems.orderId, orderId)))
      .get();
    if (!row) {
      sendError(res, 404, "NOT_FOUND", "Order item not found.");
      return;
    }
    if (row.isCancelled) {
      sendError(res, 400, "ITEM_CANCELLED", "This line was cancelled.");
      return;
    }

    const hasQty = Object.prototype.hasOwnProperty.call(body, "quantity");
    const hasNotes = Object.prototype.hasOwnProperty.call(body, "notes");

    if (hasQty) {
      const q =
        typeof body.quantity === "number" ? body.quantity : Number.parseInt(String(body.quantity), 10);
      if (!Number.isInteger(q) || q < 1) {
        sendError(res, 400, "INVALID_QUANTITY", "quantity must be >= 1.");
        return;
      }
      if (row.kotSentAt !== null) {
        sendError(res, 400, "SENT_ITEM_QTY", "Quantity of items already sent to the kitchen cannot be changed here.");
        return;
      }
      db.update(orderItems).set({ quantity: q }).where(eq(orderItems.id, itemId)).run();
    }

    if (hasNotes) {
      const notes = typeof body.notes === "string" ? body.notes.trim() || null : null;
      db.update(orderItems).set({ notes }).where(eq(orderItems.id, itemId)).run();
    }

    const updated = db.select().from(orderItems).where(eq(orderItems.id, itemId)).get();
    if (!updated) {
      sendError(res, 500, "UPDATE_FAILED", "Update failed.");
      return;
    }
    sendSuccess(res, { order_item: mapOrderItem(db, updated) });
  });

  router.delete("/:id/items/:itemId", (req, res) => {
    if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    const itemId = Number.parseInt(req.params.itemId, 10);
    if (!Number.isInteger(orderId) || !Number.isInteger(itemId)) {
      sendError(res, 400, "INVALID_ID", "Invalid id.");
      return;
    }
    const userId = getUserId(req);
    if (userId === null) {
      sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
      return;
    }
    const db = getDb();
    const row = db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.id, itemId), eq(orderItems.orderId, orderId)))
      .get();
    if (!row) {
      sendError(res, 404, "NOT_FOUND", "Order item not found.");
      return;
    }
    if (row.isCancelled) {
      sendError(res, 400, "ALREADY_CANCELLED", "Item already cancelled.");
      return;
    }
    if (row.foodReadyNotifiedAt) {
      sendError(
        res,
        400,
        "ITEM_ALREADY_COOKED",
        "This item is already marked cooked by the kitchen and cannot be removed."
      );
      return;
    }

    const now = new Date().toISOString();
    const wasSentToKitchen = Boolean(row.kotSentAt);
    const kotEventId = wasSentToKitchen ? randomUUID() : null;

    db.update(orderItems).set({ isCancelled: 1 }).where(eq(orderItems.id, itemId)).run();

    let batchIns: typeof kotBatches.$inferSelect | null = null;
    if (wasSentToKitchen) {
      // Sprint 28 — the cancellation batch must target the same kitchen as the
      // original KOT so the right station sees the strike-through. We look up the
      // originating batch via kot_batch_items → kot_batches.kitchen_id.
      const originBatch = db
        .select({ kitchenId: kotBatches.kitchenId })
        .from(kotBatchItems)
        .innerJoin(kotBatches, eq(kotBatchItems.kotBatchId, kotBatches.id))
        .where(eq(kotBatchItems.orderItemId, itemId))
        .orderBy(asc(kotBatches.id))
        .get();
      const originKitchenId = originBatch?.kitchenId ?? null;
      batchIns = db
        .insert(kotBatches)
        .values({
          orderId,
          sentBy: userId,
          sentAt: now,
          deliveryStatus: "SENT",
          retryCount: 0,
          kotEventId,
          isCancellation: 1,
          kitchenId: originKitchenId,
        })
        .returning()
        .get();
      if (!batchIns) {
        sendError(res, 500, "KOT_FAILED", "Could not create cancellation batch.");
        return;
      }
      db.insert(kotBatchItems).values({ kotBatchId: batchIns.id, orderItemId: itemId }).run();
    }

    insertAuditLog({
      userId,
      action: "ORDER_UPDATED",
      entityType: "order_item",
      entityId: itemId,
      oldValue: { is_cancelled: 0 },
      newValue: { is_cancelled: 1, kot_batch_id: batchIns?.id ?? null },
    });

    if (batchIns && kotEventId) {
      const payload = buildKotSocketPayload(db, batchIns.id, kotEventId, true);
      if (payload) {
        emitKotSent(payload);
      }
      const kitchenOk = isKotDeliveryLikelyOk();
      db.update(kotBatches)
        .set({ deliveryStatus: kitchenOk ? "DELIVERED" : "QUEUED" })
        .where(eq(kotBatches.id, batchIns.id))
        .run();
      if (!kitchenOk && payload) {
        emitToUser(userId, "KOT_DELIVERY_FAILED", {
          ...payload,
          kot_batch_id: batchIns.id,
          message:
            "Kitchen display unreachable. KOT is queued for retry. If urgent, contact kitchen staff directly.",
        });
      }
      recordSyncEventFromRequest(req, "KOT_SENT", {
        order_id: orderId,
        kot_batch_id: batchIns.id,
        kot_event_id: kotEventId,
        kitchen_id: batchIns.kitchenId ?? null,
        is_cancellation: true,
      });
    } else {
      recordSyncEventFromRequest(req, "ORDER_UPDATED", {
        order_id: orderId,
        order_item_id: itemId,
        is_cancelled: true,
      });
    }

    console.log("[kot] cancellation P2P fallback (best-effort): logged only");

    sendSuccess(res, { ok: true, kot_batch_id: batchIns?.id ?? null, kot_event_id: kotEventId });
  });

  router.post("/:id/kot", (req, res) => {
    if (!checkPermission(req, res, "CAN_SEND_KOT")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }
    const userId = getUserId(req);
    if (userId === null) {
      sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
      return;
    }

    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const idsRaw = body.order_item_ids;
    if (!Array.isArray(idsRaw) || idsRaw.length === 0) {
      sendError(res, 400, "INVALID_BODY", "order_item_ids required.");
      return;
    }
    const orderItemIds = idsRaw
      .map((x) => (typeof x === "number" ? x : Number.parseInt(String(x), 10)))
      .filter((n) => Number.isInteger(n));
    const uniqueIds = [...new Set(orderItemIds)];
    if (uniqueIds.length === 0) {
      sendError(res, 400, "INVALID_BODY", "order_item_ids required.");
      return;
    }
    if (uniqueIds.length !== orderItemIds.length) {
      sendError(res, 400, "INVALID_BODY", "Duplicate order_item_ids.");
      return;
    }

    const db = getDb();
    const orderRow = db.select().from(orders).where(eq(orders.id, orderId)).get();
    if (!orderRow) {
      sendError(res, 404, "NOT_FOUND", "Order not found.");
      return;
    }
    if (orderRow.orderType === "BANQUET" && orderRow.banquetBookingId != null) {
      const bb = db.select().from(banquetBookings).where(eq(banquetBookings.id, orderRow.banquetBookingId)).get();
      if (!bb || bb.status !== "active") {
        sendError(res, 400, "BANQUET_NOT_ACTIVE", "KOT can only be sent once the banquet is active.");
        return;
      }
    }

    const rows = db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.orderId, orderId), inArray(orderItems.id, uniqueIds)))
      .all();
    if (rows.length !== uniqueIds.length) {
      sendError(res, 400, "INVALID_ITEMS", "One or more items do not belong to this order.");
      return;
    }
    for (const r of rows) {
      if (r.isCancelled) {
        sendError(res, 400, "ITEM_CANCELLED", "Cannot KOT a cancelled line.");
        return;
      }
      if (r.kotSentAt !== null) {
        sendError(res, 400, "ALREADY_KOT", "An item is already included in a KOT batch.");
        return;
      }
    }

    // Sprint 29 — branch routing from `kitchen_config` (mapped to legacy KOT modes).
    const branchId = orderRow.branchId;
    const cfg = db
      .select({ routingMode: kitchenConfig.routingMode })
      .from(kitchenConfig)
      .where(eq(kitchenConfig.branchId, branchId))
      .get();
    type Mode = "SINGULAR" | "FLOOR_LOCKED" | "UNIVERSAL";
    const mode: Mode = routingModeToLegacy(cfg?.routingMode) as Mode;

    const branchKitchens = db
      .select()
      .from(kitchens)
      .where(and(eq(kitchens.branchId, branchId), eq(kitchens.isActive, 1)))
      .all();
    const allKitchens = db.select().from(kitchens).where(eq(kitchens.branchId, branchId)).all();
    const kitchenById = new Map(allKitchens.map((k) => [k.id, k]));
    const mainKitchenRow = allKitchens.find((k) => k.isMain === 1) ?? allKitchens[0] ?? null;
    const mainKitchenId = mainKitchenRow?.id ?? null;

    // For each order_item we send: resolve kitchen (direct assignment or station group).
    type ItemRouting = {
      orderItemId: number;
      itemName: string;
      kitchenId: number | null;
      stationGroupId: number | null;
      stationGroupName: string | null;
    };
    const itemRoutings: ItemRouting[] = [];
    const blockedItems: string[] = [];
    const roundRobinUpdates = new Map<number, number>();
    for (const r of rows) {
      const variant = db.select({ itemId: variants.itemId }).from(variants).where(eq(variants.id, r.variantId)).get();
      const menuItem = variant
        ? db
            .select({
              id: items.id,
              kitchenId: items.kitchenId,
              stationGroupId: items.stationGroupId,
            })
            .from(items)
            .where(eq(items.id, variant.itemId))
            .get()
        : null;
      const kitchenIdForItem = menuItem?.kitchenId ?? null;
      const sgId = menuItem?.stationGroupId ?? null;
      let sgName: string | null = null;
      if (sgId != null) {
        const sgRow = db.select({ name: stationGroups.name }).from(stationGroups).where(eq(stationGroups.id, sgId)).get();
        sgName = sgRow?.name ?? null;
      }
      itemRoutings.push({
        orderItemId: r.id,
        itemName: r.itemNameSnapshot,
        kitchenId: kitchenIdForItem,
        stationGroupId: sgId,
        stationGroupName: sgName,
      });
      if (mode !== "SINGULAR" && kitchenIdForItem == null && sgId == null) {
        blockedItems.push(r.itemNameSnapshot);
      }
    }

    // Step 2 — Block unassigned items in routed modes.
    if (mode !== "SINGULAR" && blockedItems.length > 0) {
      sendError(
        res,
        400,
        "KITCHEN_UNASSIGNED",
        "KOT cannot be sent. The following items have no kitchen assigned or their kitchen is inactive with no fallback.",
        { blocked_items: [...new Set(blockedItems)] }
      );
      return;
    }

    type ResolvedRouting = {
      orderItemId: number;
      itemName: string;
      kitchenId: number | null;
      resolvedKitchenId: number | null;
      usedFallbackChain: boolean;
      deferLeastLoaded?: StationGroupDeferLeastLoaded;
    };
    const resolvedRoutings: ResolvedRouting[] = [];
    for (const r of itemRoutings) {
      let rawKitchenId = r.kitchenId;
      if (mode !== "SINGULAR" && r.stationGroupId != null) {
        const sgResult = resolveStationGroupKitchen(
          db,
          branchId,
          r.stationGroupId,
          r.stationGroupName ?? "Station Group",
          { deferLeastLoaded: true }
        );
        if (!sgResult.ok) {
          blockedItems.push(r.itemName);
          continue;
        }
        if ("deferLeastLoaded" in sgResult) {
          resolvedRoutings.push({
            orderItemId: r.orderItemId,
            itemName: r.itemName,
            kitchenId: rawKitchenId,
            resolvedKitchenId: null,
            usedFallbackChain: false,
            deferLeastLoaded: sgResult.deferLeastLoaded,
          });
          continue;
        }
        rawKitchenId = sgResult.kitchenId;
        if (sgResult.roundRobinUpdate) {
          roundRobinUpdates.set(sgResult.roundRobinUpdate.groupId, sgResult.roundRobinUpdate.kitchenId);
        }
      }
      const kotTarget = resolveKotTargetKitchenId(kitchenById, rawKitchenId, mode, mainKitchenId);
      if (kotTarget.errorCode === "INACTIVE_NO_FALLBACK") {
        sendError(
          res,
          400,
          "KITCHEN_INACTIVE_NO_FALLBACK",
          `Item '${r.itemName}' is assigned to an inactive kitchen with no fallback.`
        );
        return;
      }
      if (kotTarget.resolvedId == null) {
        if (mode !== "SINGULAR") {
          blockedItems.push(r.itemName);
          continue;
        }
        sendError(
          res,
          400,
          "KITCHEN_UNAVAILABLE",
          `Item '${r.itemName}' is assigned to a kitchen that is no longer active. Reassign it before sending KOTs.`
        );
        return;
      }
      resolvedRoutings.push({
        orderItemId: r.orderItemId,
        itemName: r.itemName,
        kitchenId: rawKitchenId,
        resolvedKitchenId: kotTarget.resolvedId,
        usedFallbackChain: kotTarget.usedFallbackChain,
      });
    }

    if (mode !== "SINGULAR" && blockedItems.length > 0) {
      sendError(
        res,
        400,
        "KITCHEN_UNASSIGNED",
        "KOT cannot be sent. The following items have no kitchen assigned or their kitchen is inactive with no fallback.",
        { blocked_items: [...new Set(blockedItems)] }
      );
      return;
    }

    const tableFloorId =
      mode === "FLOOR_LOCKED" && orderRow.tableId != null
        ? (db
            .select({ floorId: restaurantTables.floorId })
            .from(restaurantTables)
            .where(eq(restaurantTables.id, orderRow.tableId))
            .get()?.floorId ?? null)
        : null;

    const assertFloorLockedKitchen = (r: ResolvedRouting): void => {
      if (mode !== "FLOOR_LOCKED" || r.usedFallbackChain || r.resolvedKitchenId == null) {
        return;
      }
      const k = kitchenById.get(r.resolvedKitchenId) ?? null;
      if (!k) {
        throw new KotRoutingError(
          "KITCHEN_UNAVAILABLE",
          `Item '${r.itemName}' is assigned to a kitchen that is no longer active. Reassign it before sending KOTs.`
        );
      }
      if (k.floorId == null) {
        throw new KotRoutingError(
          "KITCHEN_FLOOR_MISSING",
          `Kitchen '${k.name}' has no floor assigned. Please assign a floor to this kitchen in Business Configuration before sending KOTs.`
        );
      }
      if (k.floorId !== tableFloorId) {
        throw new KotRoutingError(
          "KITCHEN_FLOOR_MISMATCH",
          `Item '${r.itemName}' is assigned to '${k.name}' on a different floor. In Floor-Locked mode, items must be assigned to a kitchen on the same floor as the table.`
        );
      }
    };

    // Step 3 — Floor validation for routings already resolved (round-robin / direct kitchen).
    if (mode === "FLOOR_LOCKED" && orderRow.tableId != null) {
      for (const r of resolvedRoutings) {
        if (r.deferLeastLoaded) {
          continue;
        }
        try {
          assertFloorLockedKitchen(r);
        } catch (e) {
          if (e instanceof KotRoutingError) {
            sendError(res, e.status, e.code, e.message);
            return;
          }
          throw e;
        }
      }
    }

    const kotEventId = randomUUID();
    const now = new Date().toISOString();

    type CreatedBatch = { id: number; kitchenId: number | null; itemIds: number[] };
    const created: CreatedBatch[] = [];

    try {
      runSqliteExclusiveTransaction(() => {
        for (const r of resolvedRoutings) {
          if (!r.deferLeastLoaded) {
            continue;
          }
          const picked = pickLeastLoadedKitchen(db, branchId, r.deferLeastLoaded.memberIds);
          if (picked == null) {
            throw new KotRoutingError(
              "KITCHEN_UNAVAILABLE",
              `Station Group '${r.deferLeastLoaded.groupName}' has no active kitchens.`
            );
          }
          const kotTarget = resolveKotTargetKitchenId(kitchenById, picked, mode, mainKitchenId);
          if (kotTarget.errorCode === "INACTIVE_NO_FALLBACK") {
            throw new KotRoutingError(
              "KITCHEN_INACTIVE_NO_FALLBACK",
              `Item '${r.itemName}' is assigned to an inactive kitchen with no fallback.`
            );
          }
          if (kotTarget.resolvedId == null) {
            throw new KotRoutingError(
              "KITCHEN_UNAVAILABLE",
              `Item '${r.itemName}' is assigned to a kitchen that is no longer active. Reassign it before sending KOTs.`
            );
          }
          r.kitchenId = picked;
          r.resolvedKitchenId = kotTarget.resolvedId;
          r.usedFallbackChain = kotTarget.usedFallbackChain;
          delete r.deferLeastLoaded;
          assertFloorLockedKitchen(r);
        }

        const groups = new Map<number | null, number[]>();
        for (const r of resolvedRoutings) {
          if (r.resolvedKitchenId == null) {
            throw new KotRoutingError("KITCHEN_UNAVAILABLE", `Item '${r.itemName}' could not be routed to a kitchen.`);
          }
          const key = r.resolvedKitchenId;
          const list = groups.get(key) ?? [];
          list.push(r.orderItemId);
          groups.set(key, list);
        }

        for (const [kitchenId, itemIds] of groups) {
          const batchIns = db
            .insert(kotBatches)
            .values({
              branchId,
              orderId,
              sentBy: userId,
              sentAt: now,
              deliveryStatus: "SENT",
              retryCount: 0,
              kotEventId,
              isCancellation: 0,
              kitchenId: kitchenId ?? null,
            })
            .returning()
            .get();
          if (!batchIns) {
            throw new Error("KOT_FAILED");
          }
          for (const oiid of itemIds) {
            db.insert(kotBatchItems).values({ kotBatchId: batchIns.id, orderItemId: oiid }).run();
            db.update(orderItems).set({ kotSentAt: now }).where(eq(orderItems.id, oiid)).run();
          }
          created.push({ id: batchIns.id, kitchenId: kitchenId ?? null, itemIds });
        }
        for (const [groupId, lastKid] of roundRobinUpdates) {
          db.update(stationGroups)
            .set({ roundRobinLastKitchenId: lastKid, updatedAt: now })
            .where(eq(stationGroups.id, groupId))
            .run();
        }
      });
    } catch (e) {
      if (e instanceof KotRoutingError) {
        sendError(res, e.status, e.code, e.message);
        return;
      }
      console.error("[kot] failed to create routed batches:", e);
      sendError(res, 500, "KOT_FAILED", "Could not create KOT batch.");
      return;
    }

    if (created.length === 0) {
      sendError(res, 500, "KOT_FAILED", "Could not create KOT batch.");
      return;
    }

    const kitchenOk = isKotDeliveryLikelyOk();
    const responseBatches: {
      kot_batch_id: number;
      kitchen_id: number | null;
      kitchen_name: string | null;
      item_count: number;
    }[] = [];

    for (const cb of created) {
      const payload = buildKotSocketPayload(db, cb.id, kotEventId, false);
      if (payload) {
        emitKotSent({ branch_id: branchId, ...payload });
      }
      db.update(kotBatches)
        .set({ deliveryStatus: kitchenOk ? "DELIVERED" : "QUEUED" })
        .where(eq(kotBatches.id, cb.id))
        .run();
      if (!kitchenOk && payload) {
        emitToUser(userId, "KOT_DELIVERY_FAILED", {
          ...payload,
          kot_batch_id: cb.id,
          message:
            "Kitchen display unreachable. KOT is queued for retry. If urgent, contact kitchen staff directly.",
        });
      }
      recordSyncEventFromRequest(req, "KOT_SENT", {
        order_id: orderId,
        kot_batch_id: cb.id,
        kot_event_id: kotEventId,
        kitchen_id: cb.kitchenId,
        is_cancellation: false,
      });
      const k = cb.kitchenId != null ? kitchenById.get(cb.kitchenId) ?? null : null;
      responseBatches.push({
        kot_batch_id: cb.id,
        kitchen_id: cb.kitchenId,
        kitchen_name: k?.name ?? null,
        item_count: cb.itemIds.length,
      });
    }
    console.log("[kot] primary emit done; P2P fallback best-effort (logged)");

    insertAuditLog({
      userId,
      action: "ORDER_UPDATED",
      entityType: "order",
      entityId: orderId,
      oldValue: null,
      newValue: {
        order_item_ids: uniqueIds,
        kot_batches: responseBatches.map((b) => ({ id: b.kot_batch_id, kitchen_id: b.kitchen_id })),
      },
    });

    // Backwards-compatible response: keep `kot_batch_id` + `payload` populated with
    // the first created batch so legacy callers continue working, but also surface
    // the full list under `kot_batches` for Sprint 28 multi-kitchen callers.
    const firstId = created[0]!.id;
    const firstPayload = buildKotSocketPayload(db, firstId, kotEventId, false);
    sendSuccess(res, {
      kot_batch_id: firstId,
      kot_event_id: kotEventId,
      payload: firstPayload,
      kot_batches: responseBatches,
    });
  });

  /**
   * Sprint 24 (revision) — apply a loyalty deal to an order. Adds the deal's items as
   * `order_items` rows with `priceSnapshot = 0` and `isLoyaltyReward = 1`, and stamps the
   * order with `loyaltyDealId`. Replaces any previously-applied deal (only one allowed at
   * a time per order). The request can be made up until the order is COMPLETED — after
   * that the items are part of the cart and the cashier should remove the deal first if
   * they want to swap.
   */
  router.post("/:id/loyalty-deal", (req, res) => {
    if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const dealId = Number(body.deal_id);
    if (!Number.isInteger(dealId)) {
      sendError(res, 400, "VALIDATION_ERROR", "deal_id is required.");
      return;
    }
    const branchId = req.branch?.id;
    if (!branchId) {
      sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
      return;
    }

    const db = getDb();
    try {
      const result = db.transaction((tx) => {
        const orderRow = tx.select().from(orders).where(eq(orders.id, orderId)).get();
        if (!orderRow) throw new Error("NOT_FOUND");
        if (!branchIdsEqual(orderRow.branchId, branchId)) {
          throw new Error("NOT_FOUND");
        }
        if (orderRow.status === "BILLED" || orderRow.status === "CANCELLED") {
          throw new Error("ORDER_LOCKED");
        }
        if (orderRow.customerId == null) {
          throw new Error("CUSTOMER_REQUIRED");
        }

        const cfg = tx.select().from(loyaltyConfig).where(eq(loyaltyConfig.branchId, branchId)).get();
        if (!cfg || cfg.isEnabled !== 1) {
          throw new Error("LOYALTY_DISABLED");
        }
        const deal = tx
          .select()
          .from(loyaltyDeals)
          .where(and(eq(loyaltyDeals.id, dealId), eq(loyaltyDeals.branchId, branchId), eq(loyaltyDeals.isActive, 1)))
          .get();
        if (!deal) throw new Error("DEAL_NOT_FOUND");

        const cust = tx.select().from(customers).where(eq(customers.id, orderRow.customerId)).get();
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        if (cust.loyaltyPoints < deal.pointsRequired) {
          throw new Error("INSUFFICIENT_POINTS");
        }

        // Drop any previously-applied deal items so we don't pile up gifts. The check is
        // narrow — only loyalty-reward rows are removed; nothing the cashier added by hand
        // is touched. Cancelled rows are also kept untouched (audit trail).
        const previousLoyaltyRows = tx
          .select({ id: orderItems.id })
          .from(orderItems)
          .where(and(eq(orderItems.orderId, orderId), eq(orderItems.isLoyaltyReward, 1), eq(orderItems.isCancelled, 0)))
          .all();
        for (const r of previousLoyaltyRows) {
          tx.delete(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, r.id)).run();
          tx.delete(orderItems).where(eq(orderItems.id, r.id)).run();
        }

        const dealItemRows = tx
          .select({
            variantId: loyaltyDealItems.variantId,
            quantity: loyaltyDealItems.quantity,
            variantName: variants.name,
            variantPrice: variants.price,
            variantBranch: variants.branchId,
            variantActive: variants.isActive,
            itemName: items.name,
            itemBranch: items.branchId,
            itemId: variants.itemId,
            itemTaxable: items.isTaxable,
            itemActive: items.isActive,
          })
          .from(loyaltyDealItems)
          .innerJoin(variants, eq(loyaltyDealItems.variantId, variants.id))
          .innerJoin(items, eq(variants.itemId, items.id))
          .where(eq(loyaltyDealItems.dealId, dealId))
          .all();
        if (dealItemRows.length === 0) {
          throw new Error("DEAL_EMPTY");
        }

        const createdIds: number[] = [];
        for (const r of dealItemRows) {
          if (
            (!branchIdsEqual(r.variantBranch, branchId) && !branchIdsEqual(r.itemBranch, branchId)) ||
            r.variantActive !== 1 ||
            r.itemActive !== 1
          ) {
            throw new Error("DEAL_ITEM_UNAVAILABLE");
          }
          const ins = tx
            .insert(orderItems)
            .values({
              branchId,
              orderId,
              variantId: r.variantId,
              itemNameSnapshot: r.itemName,
              variantNameSnapshot: r.variantName,
              priceSnapshot: 0,
              isTaxableSnapshot: r.itemTaxable ? 1 : 0,
              quantity: r.quantity,
              notes: null,
              kotSentAt: null,
              isCancelled: 0,
              isLoyaltyReward: 1,
              loyaltyGstBasePrice: r.variantPrice,
            })
            .returning()
            .get();
          if (!ins) throw new Error("INSERT_FAILED");
          createdIds.push(ins.id);
        }

        tx.update(orders)
          .set({ loyaltyDealId: dealId, updatedAt: new Date().toISOString() })
          .where(eq(orders.id, orderId))
          .run();

        return { createdIds, deal };
      });

      const created = result.createdIds
        .map((cid) => {
          const r = db.select().from(orderItems).where(eq(orderItems.id, cid)).get();
          return r ? mapOrderItem(db, r) : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      recordSyncEventFromRequest(req, "ITEM_ADDED", {
        order_id: orderId,
        order_item_ids: result.createdIds,
        loyalty_deal_id: result.deal.id,
      });
      emitItemAdded({ order_id: orderId, order_item_ids: result.createdIds });

      insertAuditLog({
        userId: getUserId(req),
        branchId,
        action: "LOYALTY_DEAL_APPLIED",
        entityType: "order",
        entityId: orderId,
        oldValue: null,
        newValue: { deal_id: result.deal.id, deal_name: result.deal.name, points_required: result.deal.pointsRequired },
      });

      sendSuccess(res, {
        loyalty_deal_id: result.deal.id,
        order_items: created,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "NOT_FOUND") {
        sendError(res, 404, "NOT_FOUND", "Order not found.");
        return;
      }
      if (msg === "ORDER_LOCKED") {
        sendError(res, 400, "ORDER_LOCKED", "Loyalty deals can only be applied to active orders.");
        return;
      }
      if (msg === "CUSTOMER_REQUIRED") {
        sendError(res, 400, "CUSTOMER_REQUIRED", "Link a customer to the order before applying a loyalty deal.");
        return;
      }
      if (msg === "LOYALTY_DISABLED") {
        sendError(res, 400, "LOYALTY_DISABLED", "Loyalty programme is not enabled for this branch.");
        return;
      }
      if (msg === "DEAL_NOT_FOUND") {
        sendError(res, 404, "DEAL_NOT_FOUND", "Loyalty deal not found or inactive.");
        return;
      }
      if (msg === "CUSTOMER_NOT_FOUND") {
        sendError(res, 404, "CUSTOMER_NOT_FOUND", "Customer not found.");
        return;
      }
      if (msg === "INSUFFICIENT_POINTS") {
        sendError(res, 400, "INSUFFICIENT_POINTS", "Customer does not have enough loyalty points for this deal.");
        return;
      }
      if (msg === "DEAL_EMPTY") {
        sendError(res, 400, "DEAL_EMPTY", "This deal has no items configured.");
        return;
      }
      if (msg === "DEAL_ITEM_UNAVAILABLE") {
        sendError(res, 400, "DEAL_ITEM_UNAVAILABLE", "One of the deal items is no longer available.");
        return;
      }
      console.error("[orders/loyalty-deal apply]", e);
      sendError(res, 500, "TRANSACTION_FAILED", "Could not apply loyalty deal.");
    }
  });

  /**
   * Sprint 24 (revision) — remove the applied loyalty deal. Deletes the deal items from
   * the order and clears `loyaltyDealId`. Items already sent to the kitchen are kept (a
   * reversal KOT would be needed) — but the deal slot is cleared so the cashier can pick
   * a different deal.
   */
  router.delete("/:id/loyalty-deal", (req, res) => {
    if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }
    const branchId = req.branch?.id ?? null;
    const db = getDb();
    try {
      db.transaction((tx) => {
        const orderRow = tx.select().from(orders).where(eq(orders.id, orderId)).get();
        if (!orderRow) throw new Error("NOT_FOUND");
        if (orderRow.status === "BILLED" || orderRow.status === "CANCELLED") {
          throw new Error("ORDER_LOCKED");
        }
        const rows = tx
          .select()
          .from(orderItems)
          .where(and(eq(orderItems.orderId, orderId), eq(orderItems.isLoyaltyReward, 1), eq(orderItems.isCancelled, 0)))
          .all();
        for (const r of rows) {
          if (r.kotSentAt != null) {
            // Keep KOT-sent rows in place (they were already prepared); we just clear the
            // deal pointer so the cashier can re-apply or pick a different deal.
            continue;
          }
          tx.delete(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, r.id)).run();
          tx.delete(orderItems).where(eq(orderItems.id, r.id)).run();
        }
        tx.update(orders)
          .set({ loyaltyDealId: null, updatedAt: new Date().toISOString() })
          .where(eq(orders.id, orderId))
          .run();
      });

      insertAuditLog({
        userId: getUserId(req),
        branchId,
        action: "LOYALTY_DEAL_REMOVED",
        entityType: "order",
        entityId: orderId,
        oldValue: null,
        newValue: null,
      });

      sendSuccess(res, { ok: true });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "NOT_FOUND") {
        sendError(res, 404, "NOT_FOUND", "Order not found.");
        return;
      }
      if (msg === "ORDER_LOCKED") {
        sendError(res, 400, "ORDER_LOCKED", "Cannot edit a billed or cancelled order.");
        return;
      }
      console.error("[orders/loyalty-deal remove]", e);
      sendError(res, 500, "TRANSACTION_FAILED", "Could not remove loyalty deal.");
    }
  });

  /**
   * Sprint 25 — apply a promo rule to an order. Stamps `orders.applied_promo_id` after
   * re-validating that the promo is currently active for the branch + service mode and
   * that at least one matching line exists in the order. Promos and manual discounts are
   * mutually exclusive at billing time, but we allow stamping a promo on an order that
   * has no manual discount; the bill UI is responsible for hiding the manual picker.
   */
  router.post("/:id/promo", (req, res) => {
    if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const promoId = Number(body.promo_id);
    if (!Number.isInteger(promoId)) {
      sendError(res, 400, "VALIDATION_ERROR", "promo_id is required.");
      return;
    }
    const branchId = req.branch?.id;
    if (!branchId) {
      sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
      return;
    }

    const db = getDb();
    try {
      const result = db.transaction((tx) => {
        const orderRow = tx.select().from(orders).where(eq(orders.id, orderId)).get();
        if (!orderRow) throw new Error("NOT_FOUND");
        if (!branchIdsEqual(orderRow.branchId, branchId)) {
          throw new Error("NOT_FOUND");
        }
        if (orderRow.status === "BILLED" || orderRow.status === "CANCELLED") {
          throw new Error("ORDER_LOCKED");
        }
        const promo = tx.select().from(promoRules).where(eq(promoRules.id, promoId)).get();
        if (!promo || !branchIdsEqual(promo.branchId, branchId) || promo.isActive !== 1) {
          throw new Error("PROMO_NOT_FOUND");
        }
        tx.update(orders)
          .set({ appliedPromoId: promoId, updatedAt: new Date().toISOString() })
          .where(eq(orders.id, orderId))
          .run();
        return { promo };
      });

      insertAuditLog({
        userId: getUserId(req),
        branchId,
        action: "PROMO_APPLIED",
        entityType: "order",
        entityId: orderId,
        oldValue: null,
        newValue: { promo_id: result.promo.id, promo_name: result.promo.name },
      });

      sendSuccess(res, { applied_promo_id: result.promo.id });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "NOT_FOUND") {
        sendError(res, 404, "NOT_FOUND", "Order not found.");
        return;
      }
      if (msg === "ORDER_LOCKED") {
        sendError(res, 400, "ORDER_LOCKED", "Promos can only be applied to active orders.");
        return;
      }
      if (msg === "PROMO_NOT_FOUND") {
        sendError(res, 404, "PROMO_NOT_FOUND", "Promo rule not found or inactive.");
        return;
      }
      console.error("[orders/promo apply]", e);
      sendError(res, 500, "TRANSACTION_FAILED", "Could not apply promo.");
    }
  });

  router.delete("/:id/promo", (req, res) => {
    if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }
    const branchId = req.branch?.id ?? null;
    const db = getDb();
    try {
      db.transaction((tx) => {
        const orderRow = tx.select().from(orders).where(eq(orders.id, orderId)).get();
        if (!orderRow) throw new Error("NOT_FOUND");
        if (orderRow.status === "BILLED" || orderRow.status === "CANCELLED") {
          throw new Error("ORDER_LOCKED");
        }
        tx.update(orders)
          .set({ appliedPromoId: null, updatedAt: new Date().toISOString() })
          .where(eq(orders.id, orderId))
          .run();
      });

      insertAuditLog({
        userId: getUserId(req),
        branchId,
        action: "PROMO_REMOVED",
        entityType: "order",
        entityId: orderId,
        oldValue: null,
        newValue: null,
      });

      sendSuccess(res, { ok: true });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "NOT_FOUND") {
        sendError(res, 404, "NOT_FOUND", "Order not found.");
        return;
      }
      if (msg === "ORDER_LOCKED") {
        sendError(res, 400, "ORDER_LOCKED", "Cannot edit a billed or cancelled order.");
        return;
      }
      console.error("[orders/promo remove]", e);
      sendError(res, 500, "TRANSACTION_FAILED", "Could not remove promo.");
    }
  });

  /**
   * Sprint 27 follow-up — mark a single KOT batch as "in process" on the kitchen
   * display. Each card is now controlled independently: setting one batch in
   * process does NOT cascade to other batches on the same order, and a new KOT
   * sent to an already-IN_PROCESS order arrives as a fresh queued batch (not
   * auto-marked in process).
   *
   * On the very first batch for the order, we also bump `orders.status` from
   * PENDING → IN_PROCESS so the rest of the app (Orders panel, History, etc.)
   * still reflects "work has begun". Subsequent batches don't re-bump.
   */
  router.post("/:orderId/kot-batches/:batchId/in-process", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_ORDERS")) {
      return;
    }
    const orderId = Number.parseInt(req.params.orderId, 10);
    const batchId = Number.parseInt(req.params.batchId, 10);
    if (!Number.isInteger(orderId) || !Number.isInteger(batchId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order or batch id.");
      return;
    }
    const userId = getUserId(req);
    if (userId === null) {
      sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
      return;
    }

    const db = getDb();
    const batch = db.select().from(kotBatches).where(eq(kotBatches.id, batchId)).get();
    if (!batch || batch.orderId !== orderId) {
      sendError(res, 404, "NOT_FOUND", "KOT batch not found on this order.");
      return;
    }
    const orderRow = db.select().from(orders).where(eq(orders.id, orderId)).get();
    if (!orderRow) {
      sendError(res, 404, "NOT_FOUND", "Order not found.");
      return;
    }
    if (orderRow.status === "CANCELLED" || orderRow.status === "BILLED") {
      sendError(res, 400, "ORDER_LOCKED", "Order is no longer editable.");
      return;
    }
    if (batch.isCancellation === 1) {
      sendError(res, 400, "BATCH_IS_CANCELLATION", "Cancellation batches don't need to be started.");
      return;
    }

    const now = new Date().toISOString();
    const alreadyStarted = Boolean(batch.kitchenStartedAt);
    if (!alreadyStarted) {
      db.update(kotBatches)
        .set({ kitchenStartedAt: now })
        .where(eq(kotBatches.id, batchId))
        .run();
    }

    // First batch on a PENDING order also bumps the order's overall status so
    // POS / Orders surfaces show "In process". Subsequent batches don't re-bump.
    const prevOrderStatus = orderRow.status;
    let orderStatusBumped = false;
    if (orderRow.status === "PENDING") {
      db.update(orders)
        .set({ status: "IN_PROCESS", updatedAt: now })
        .where(eq(orders.id, orderId))
        .run();
      orderStatusBumped = true;
    }

    if (!alreadyStarted) {
      try {
        insertAuditLog({
          userId,
          branchId: orderRow.branchId,
          action: "KOT_BATCH_STARTED",
          entityType: "kot_batch",
          entityId: batchId,
          oldValue: { kitchen_started_at: null },
          newValue: { kitchen_started_at: now, order_id: orderId },
        });
      } catch (error) {
        console.error("[orders/kot-batch start] audit:", error);
      }
      try {
        recordSyncEventFromRequest(req, "KOT_BATCH_STARTED", {
          batch_id: batchId,
          order_id: orderId,
          kitchen_started_at: now,
          branch_id: orderRow.branchId,
        });
      } catch (error) {
        console.error("[orders/kot-batch start] sync:", error);
      }
    }

    // Broadcast on the same channel the kitchen view already listens to — clients
    // patch only the target batch, leaving sibling batches untouched.
    try {
      const payload = {
        batch_id: batchId,
        order_id: orderId,
        kitchen_started_at: now,
        branch_id: orderRow.branchId,
      };
      if (orderRow.branchId) {
        emitToBranch(orderRow.branchId, "KOT_BATCH_STARTED", payload);
      } else {
        emitToAll("KOT_BATCH_STARTED", payload);
      }
    } catch (error) {
      console.error("[orders/kot-batch start] emit:", error);
    }

    if (orderStatusBumped) {
      try {
        insertAuditLog({
          userId,
          branchId: orderRow.branchId,
          action: "ORDER_STATUS_CHANGED",
          entityType: "order",
          entityId: orderId,
          oldValue: { status: prevOrderStatus },
          newValue: { status: "IN_PROCESS" },
        });
      } catch (error) {
        console.error("[orders/kot-batch start] order-status audit:", error);
      }
      try {
        emitOrderStatusChanged({
          order_id: orderId,
          status: "IN_PROCESS",
          table_id: orderRow.tableId,
          order_type: orderRow.orderType,
          branch_id: orderRow.branchId,
        });
      } catch (error) {
        console.error("[orders/kot-batch start] order-status emit:", error);
      }
    }

    sendSuccess(res, {
      batch_id: batchId,
      order_id: orderId,
      kitchen_started_at: alreadyStarted ? batch.kitchenStartedAt : now,
      order_status: orderStatusBumped ? "IN_PROCESS" : prevOrderStatus,
    });
  });
};
