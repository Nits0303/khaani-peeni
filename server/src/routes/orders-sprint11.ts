import { randomUUID } from "node:crypto";
import type { Request, Router } from "express";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { getDb } from "../db";
import { kotBatchItems, kotBatches, orderItems, orders, receipts, restaurantTables } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { buildKotSocketPayload } from "../lib/kot-payload";
import { orderTotalPaise } from "../lib/order-totals";
import { emitFoodReadyAtPass, emitKotSent, emitOrderCancelled, emitOrderStatusChanged } from "../lib/order-events";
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

    let kotBatchId: number | null = null;
    let kotEventId: string | null = null;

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
            })
            .returning()
            .get();
          if (!batchIns) {
            throw new Error("KOT_FAILED");
          }
          for (const it of sentItems) {
            tx.insert(kotBatchItems).values({ kotBatchId: batchIns.id, orderItemId: it.id }).run();
          }
          kotBatchId = batchIns.id;
          kotEventId = ev;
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

    if (kotBatchId !== null && kotEventId !== null) {
      const payload = buildKotSocketPayload(db, kotBatchId, kotEventId, true);
      if (payload) {
        emitKotSent(payload);
      }
      const kitchenOk = isKotDeliveryLikelyOk();
      db.update(kotBatches)
        .set({ deliveryStatus: kitchenOk ? "DELIVERED" : "QUEUED" })
        .where(eq(kotBatches.id, kotBatchId))
        .run();
      if (!kitchenOk && payload) {
        emitToUser(userId, "KOT_DELIVERY_FAILED", {
          ...payload,
          kot_batch_id: kotBatchId,
          message:
            "Kitchen display unreachable. KOT is queued for retry. If urgent, contact kitchen staff directly.",
        });
      }
      recordSyncEventFromRequest(req, "KOT_SENT", {
        order_id: orderId,
        kot_batch_id: kotBatchId,
        kot_event_id: kotEventId,
        is_cancellation: true,
      });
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
};
