import { randomUUID } from "node:crypto";
import type { Request, Router } from "express";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { getDb } from "../db";
import {
  kotBatchItems,
  kotBatches,
  mergedTableMembers,
  mergedTables,
  orderItems,
  orders,
  receipts,
  restaurantTables,
} from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { buildKotSocketPayload } from "../lib/kot-payload";
import { orderTotalPaise } from "../lib/order-totals";
import {
  emitFoodReadyAtPass,
  emitKotSent,
  emitOrderCancelled,
  emitOrderStatusChanged,
  emitTablesUnmerged,
} from "../lib/order-events";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { emitToUser, isKotDeliveryLikelyOk } from "../socket/socket-registry";

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

export const registerOrdersSprint11Routes = (router: Router): void => {
  router.post("/:id/cancel", (req, res) => {
    if (!checkPermission(req, res, "CAN_CANCEL_ORDER")) {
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
    const reason = typeof body.reason === "string" ? body.reason.trim() || null : null;

    const db = getDb();
    const now = new Date().toISOString();

    // Sprint 28 — order cancellation may produce one cancellation batch per kitchen
    // when items have been sent to different stations.
    const cancelledBatches: { id: number; kitchenId: number | null; eventId: string }[] = [];

    try {
      db.transaction((tx) => {
        const orderRow = tx.select().from(orders).where(eq(orders.id, orderId)).get();
        if (!orderRow) {
          throw new Error("NOT_FOUND");
        }
        if (orderRow.status === "CANCELLED") {
          throw new Error("ALREADY_CANCELLED");
        }
        const billed = tx
          .select({ id: receipts.id })
          .from(receipts)
          .where(and(eq(receipts.orderId, orderId), isNull(receipts.voidedAt)))
          .get();
        if (billed) {
          throw new Error("BILLED");
        }
        if (!["PENDING", "IN_PROCESS", "COMPLETED"].includes(orderRow.status)) {
          throw new Error("NOT_CANCELLABLE");
        }

        // Pre-billing cancellations do not reverse stock (nothing deducted yet). CANCELLATION_STOCK_REVERSAL
        // notifications will apply when a future version adds pre-billing stock reservation.
        const sentItems = tx
          .select()
          .from(orderItems)
          .where(and(eq(orderItems.orderId, orderId), isNotNull(orderItems.kotSentAt), eq(orderItems.isCancelled, 0)))
          .all();

        tx.update(orderItems).set({ isCancelled: 1 }).where(and(eq(orderItems.orderId, orderId), eq(orderItems.isCancelled, 0))).run();

        tx.update(orders)
          .set({
            status: "CANCELLED",
            cancelledAt: now,
            cancelledBy: userId,
            cancelReason: reason,
            updatedAt: now,
          })
          .where(eq(orders.id, orderId))
          .run();

        if (sentItems.length > 0) {
          // Sprint 28 — bucket each sent item by the kitchen its original KOT
          // batch targeted, so cancellation strikes land on the correct station.
          const byKitchen = new Map<number | null, number[]>();
          for (const it of sentItems) {
            const origin = tx
              .select({ kitchenId: kotBatches.kitchenId })
              .from(kotBatchItems)
              .innerJoin(kotBatches, eq(kotBatchItems.kotBatchId, kotBatches.id))
              .where(eq(kotBatchItems.orderItemId, it.id))
              .get();
            const key = origin?.kitchenId ?? null;
            const arr = byKitchen.get(key) ?? [];
            arr.push(it.id);
            byKitchen.set(key, arr);
          }
          for (const [kitchenId, itemIds] of byKitchen) {
            const ev = randomUUID();
            const batchIns = tx
              .insert(kotBatches)
              .values({
                orderId,
                sentBy: userId,
                sentAt: now,
                deliveryStatus: "SENT",
                retryCount: 0,
                kotEventId: ev,
                isCancellation: 1,
                kitchenId: kitchenId ?? null,
              })
              .returning()
              .get();
            if (!batchIns) {
              throw new Error("KOT_FAILED");
            }
            for (const oiid of itemIds) {
              tx.insert(kotBatchItems).values({ kotBatchId: batchIns.id, orderItemId: oiid }).run();
            }
            cancelledBatches.push({ id: batchIns.id, kitchenId: kitchenId ?? null, eventId: ev });
          }
        }
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "NOT_FOUND") {
        sendError(res, 404, "NOT_FOUND", "Order not found.");
        return;
      }
      if (msg === "ALREADY_CANCELLED") {
        sendError(res, 400, "ALREADY_CANCELLED", "Order is already cancelled.");
        return;
      }
      if (msg === "BILLED") {
        sendError(res, 400, "BILLED", "Billed orders cannot be cancelled from here.");
        return;
      }
      if (msg === "NOT_CANCELLABLE") {
        sendError(res, 400, "NOT_CANCELLABLE", "This order cannot be cancelled.");
        return;
      }
      console.error("[orders/cancel]", e);
      sendError(res, 500, "CANCEL_FAILED", "Could not cancel order.");
      return;
    }

    insertAuditLog({
      userId,
      action: "ORDER_CANCELLED",
      entityType: "order",
      entityId: orderId,
      oldValue: { status: "previous" },
      newValue: { reason },
    });

    const updated = db.select().from(orders).where(eq(orders.id, orderId)).get();
    if (!updated) {
      sendError(res, 500, "LOAD_FAILED", "Could not load order.");
      return;
    }

    if (cancelledBatches.length > 0) {
      const kitchenOk = isKotDeliveryLikelyOk();
      for (const cb of cancelledBatches) {
        const payload = buildKotSocketPayload(db, cb.id, cb.eventId, true);
        if (payload) {
          emitKotSent(payload);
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
          kot_event_id: cb.eventId,
          kitchen_id: cb.kitchenId,
          is_cancellation: true,
        });
      }
    }

    emitOrderStatusChanged({
      order_id: orderId,
      status: "CANCELLED",
      table_id: updated.tableId,
      order_type: updated.orderType,
    });

    emitOrderCancelled({
      order_id: orderId,
      table_id: updated.tableId,
      order_type: updated.orderType,
      customer_name: updated.customerName,
      reason,
    });

    // If this cancelled order was the anchor of an active merge group, dissolve
    // the group so the formerly-merged tables are released on the canvas and the
    // order is no longer reachable via its old shared entry.
    try {
      const activeMerge = db
        .select()
        .from(mergedTables)
        .where(and(eq(mergedTables.orderId, orderId), eq(mergedTables.isActive, 1)))
        .get();
      if (activeMerge) {
        const memberIds = db
          .select({ id: mergedTableMembers.tableId })
          .from(mergedTableMembers)
          .where(eq(mergedTableMembers.mergeId, activeMerge.id))
          .all()
          .map((m) => m.id);
        db.delete(mergedTableMembers).where(eq(mergedTableMembers.mergeId, activeMerge.id)).run();
        db.update(mergedTables).set({ isActive: 0 }).where(eq(mergedTables.id, activeMerge.id)).run();

        try {
          insertAuditLog({
            userId,
            branchId: updated.branchId,
            action: "TABLES_AUTO_UNMERGED",
            entityType: "merge",
            entityId: activeMerge.id,
            oldValue: { table_ids: memberIds },
            newValue: { reason: "ORDER_CANCELLED" },
          });
        } catch (auditErr) {
          console.error("[orders/cancel] failed to write auto-unmerge audit:", auditErr);
        }
        try {
          recordSyncEventFromRequest(req, "TABLES_UNMERGED", {
            merge_id: activeMerge.id,
            affected_table_ids: memberIds,
            branch_id: updated.branchId,
          });
        } catch (syncErr) {
          console.error("[orders/cancel] failed to record sync event:", syncErr);
        }
        try {
          emitTablesUnmerged({
            merge_id: activeMerge.id,
            affected_table_ids: memberIds,
            branch_id: updated.branchId,
          });
        } catch (emitErr) {
          console.error("[orders/cancel] failed to emit TABLES_UNMERGED:", emitErr);
        }
      }
    } catch (mergeErr) {
      console.error("[orders/cancel] failed during auto-unmerge:", mergeErr);
    }

    const tname =
      updated.tableId !== null
        ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, updated.tableId)).get()?.name ??
          null
        : null;
    const paymentStatus =
      updated.orderType === "DELIVERY"
        ? (db.select({ paymentStatus: receipts.paymentStatus }).from(receipts).where(eq(receipts.orderId, orderId)).get()?.paymentStatus ??
          "NOT_PAID")
        : null;

    sendSuccess(res, {
      order: {
        id: updated.id,
        order_type: updated.orderType,
        status: updated.status,
        table_id: updated.tableId,
        table_name: tname,
        customer_id: updated.customerId,
        customer_name: updated.customerName,
        customer_phone: updated.customerPhone,
        delivery_address: updated.deliveryAddress,
        delivery_person: updated.deliveryPerson,
        token_number: updated.tokenNumber,
        created_by: updated.createdBy,
        created_at: updated.createdAt,
        service_date: updated.serviceDate,
        tax_calc_mode_snapshot: updated.taxCalcModeSnapshot,
        branch_id: updated.branchId,
        total_paise: orderTotalPaise(db, updated.id),
        payment_status: paymentStatus,
      },
    });
  });

  /** Kitchen / anyone with ACCESS_ORDERS: signal food ready at pass (does not change order status). */
  router.post("/:id/food-ready", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_ORDERS")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }
    const db = getDb();
    const row = db.select().from(orders).where(eq(orders.id, orderId)).get();
    if (!row) {
      sendError(res, 404, "NOT_FOUND", "Order not found.");
      return;
    }
    if (row.status === "CANCELLED") {
      sendError(res, 400, "INVALID_STATE", "Order is cancelled.");
      return;
    }
    const tname =
      row.tableId !== null
        ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, row.tableId)).get()?.name ?? null
        : null;
    const now = new Date().toISOString();
    db.update(orders)
      .set({
        foodReadyNotifiedAt: row.foodReadyNotifiedAt ?? now,
        updatedAt: now,
      })
      .where(eq(orders.id, orderId))
      .run();

    emitFoodReadyAtPass({
      order_id: orderId,
      order_type: row.orderType,
      table_name: tname,
      customer_name: row.customerName,
      token_number: row.tokenNumber,
    });
    sendSuccess(res, { ok: true });
  });

  /**
   * Per-item "Cooked — notify floor" — kitchen marks a single order_item as cooked.
   * Sticky: never overwritten by subsequent KOTs being sent. Once set, the waiter view
   * shows a permanent "Cooked" badge next to that line.
   */
  router.post("/:id/items/:itemId/food-ready", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_ORDERS")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    const itemId = Number.parseInt(req.params.itemId, 10);
    if (!Number.isInteger(orderId) || !Number.isInteger(itemId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order or item id.");
      return;
    }
    const db = getDb();
    const orderRow = db.select().from(orders).where(eq(orders.id, orderId)).get();
    if (!orderRow) {
      sendError(res, 404, "NOT_FOUND", "Order not found.");
      return;
    }
    if (orderRow.status === "CANCELLED") {
      sendError(res, 400, "INVALID_STATE", "Order is cancelled.");
      return;
    }
    const item = db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.id, itemId), eq(orderItems.orderId, orderId)))
      .get();
    if (!item) {
      sendError(res, 404, "NOT_FOUND", "Order item not found.");
      return;
    }
    if (item.isCancelled) {
      sendError(res, 400, "INVALID_STATE", "Item is cancelled.");
      return;
    }
    const now = new Date().toISOString();
    if (!item.foodReadyNotifiedAt) {
      db.update(orderItems)
        .set({ foodReadyNotifiedAt: now })
        .where(eq(orderItems.id, itemId))
        .run();
    }
    const updated = db.select().from(orderItems).where(eq(orderItems.id, itemId)).get();

    const tname =
      orderRow.tableId !== null
        ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, orderRow.tableId)).get()?.name ?? null
        : null;

    // Stamp the order-level timestamp on the first item cooked (kept for legacy/analytics).
    if (!orderRow.foodReadyNotifiedAt) {
      db.update(orders).set({ foodReadyNotifiedAt: now, updatedAt: now }).where(eq(orders.id, orderId)).run();
    }

    emitFoodReadyAtPass({
      order_id: orderId,
      order_type: orderRow.orderType,
      table_name: tname,
      customer_name: orderRow.customerName,
      token_number: orderRow.tokenNumber,
    });
    sendSuccess(res, {
      ok: true,
      order_item_id: itemId,
      food_ready_notified_at: updated?.foodReadyNotifiedAt ?? now,
    });
  });

  /**
   * Cleanly drop a PENDING order shell that never received any items / KOTs.
   * The dine-in capture flow creates an empty PENDING order before the staff
   * actually adds items; if they back out without sending anything, that empty
   * order would otherwise linger on the table picker forever. This endpoint is
   * the safe back-out cleanup: it only fires when the order is genuinely empty,
   * so it can never delete real work in flight from another device.
   */
  router.post("/:id/discard-empty", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_ORDERS")) {
      return;
    }
    const orderId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }
    const db = getDb();
    const orderRow = db.select().from(orders).where(eq(orders.id, orderId)).get();
    if (!orderRow) {
      sendSuccess(res, { discarded: false, reason: "NOT_FOUND" });
      return;
    }
    if (orderRow.status !== "PENDING") {
      sendSuccess(res, { discarded: false, reason: "NOT_PENDING" });
      return;
    }
    const hasItem = db
      .select({ id: orderItems.id })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId))
      .limit(1)
      .get();
    if (hasItem) {
      sendSuccess(res, { discarded: false, reason: "HAS_ITEMS" });
      return;
    }
    const hasKot = db
      .select({ id: kotBatches.id })
      .from(kotBatches)
      .where(eq(kotBatches.orderId, orderId))
      .limit(1)
      .get();
    if (hasKot) {
      sendSuccess(res, { discarded: false, reason: "HAS_KOT" });
      return;
    }
    // Block discard if the order is currently anchoring an active merge group
    // (staff might still be on the shared order panel from another device).
    const activeMerge = db
      .select({ id: mergedTables.id })
      .from(mergedTables)
      .where(and(eq(mergedTables.orderId, orderId), eq(mergedTables.isActive, 1)))
      .get();
    if (activeMerge) {
      sendSuccess(res, { discarded: false, reason: "IN_MERGE_GROUP" });
      return;
    }

    try {
      db.delete(orders).where(eq(orders.id, orderId)).run();
    } catch (e) {
      console.error("[orders/discard-empty] delete failed:", e);
      sendError(res, 500, "DISCARD_FAILED", "Could not discard empty order.");
      return;
    }

    emitOrderCancelled({
      order_id: orderId,
      table_id: orderRow.tableId,
      order_type: orderRow.orderType,
      customer_name: orderRow.customerName,
      reason: null,
    });
    try {
      recordSyncEventFromRequest(req, "ORDER_CANCELLED", {
        order_id: orderId,
        table_id: orderRow.tableId,
        reason: "DISCARD_EMPTY",
      });
    } catch (syncErr) {
      console.error("[orders/discard-empty] failed to record sync event:", syncErr);
    }

    sendSuccess(res, { discarded: true });
  });
};
