import { randomUUID } from "node:crypto";
import type { Request, Router } from "express";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "../db";
import {
  items,
  kotBatchItems,
  kotBatches,
  modifiers,
  orderItemModifiers,
  orderItems,
  orders,
  receipts,
  restaurantTables,
  users,
  variants,
} from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { buildKotSocketPayload } from "../lib/kot-payload";
import { emitItemAdded, emitKotSent } from "../lib/order-events";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { emitToUser, getKitchenDisplaySocketCount } from "../socket/socket-registry";

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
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

    const timeline: { type: string; at: string; title: string; detail: string | null }[] = [];
    timeline.push({ type: "created", at: orderRow.createdAt, title: "Order created", detail: null });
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
        cancelled_at: orderRow.cancelledAt,
        cancelled_by: orderRow.cancelledBy,
        cancelled_by_name: canceller?.name ?? null,
        cancel_reason: orderRow.cancelReason,
        service_date: orderRow.serviceDate,
        branch_id: orderRow.branchId,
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
    if (!row.kotSentAt) {
      sendError(res, 400, "NOT_SENT", "Only items already sent to the kitchen can be cancelled this way.");
      return;
    }
    if (row.isCancelled) {
      sendError(res, 400, "ALREADY_CANCELLED", "Item already cancelled.");
      return;
    }

    const now = new Date().toISOString();
    const kotEventId = randomUUID();

    db.update(orderItems).set({ isCancelled: 1 }).where(eq(orderItems.id, itemId)).run();

    const batchIns = db
      .insert(kotBatches)
      .values({
        orderId,
        sentBy: userId,
        sentAt: now,
        deliveryStatus: "SENT",
        retryCount: 0,
        kotEventId,
        isCancellation: 1,
      })
      .returning()
      .get();
    if (!batchIns) {
      sendError(res, 500, "KOT_FAILED", "Could not create cancellation batch.");
      return;
    }
    db.insert(kotBatchItems).values({ kotBatchId: batchIns.id, orderItemId: itemId }).run();

    insertAuditLog({
      userId,
      action: "ORDER_UPDATED",
      entityType: "order_item",
      entityId: itemId,
      oldValue: { is_cancelled: 0 },
      newValue: { is_cancelled: 1, kot_batch_id: batchIns.id },
    });

    const payload = buildKotSocketPayload(db, batchIns.id, kotEventId, true);
    if (payload) {
      emitKotSent(payload);
    }
    const kitchenOk = getKitchenDisplaySocketCount() > 0;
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
      is_cancellation: true,
    });

    console.log("[kot] cancellation P2P fallback (best-effort): logged only");

    sendSuccess(res, { ok: true, kot_batch_id: batchIns.id, kot_event_id: kotEventId });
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

    const kotEventId = randomUUID();
    const now = new Date().toISOString();

    const batchIns = db
      .insert(kotBatches)
      .values({
        orderId,
        sentBy: userId,
        sentAt: now,
        deliveryStatus: "SENT",
        retryCount: 0,
        kotEventId,
        isCancellation: 0,
      })
      .returning()
      .get();
    if (!batchIns) {
      sendError(res, 500, "KOT_FAILED", "Could not create KOT batch.");
      return;
    }

    for (const oiid of uniqueIds) {
      db.insert(kotBatchItems).values({ kotBatchId: batchIns.id, orderItemId: oiid }).run();
      db.update(orderItems).set({ kotSentAt: now }).where(eq(orderItems.id, oiid)).run();
    }

    const payload = buildKotSocketPayload(db, batchIns.id, kotEventId, false);
    if (payload) {
      emitKotSent(payload);
    }
    console.log("[kot] primary emit done; P2P fallback best-effort (logged)");

    const kitchenOk = getKitchenDisplaySocketCount() > 0;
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
      is_cancellation: false,
    });

    insertAuditLog({
      userId,
      action: "ORDER_UPDATED",
      entityType: "order",
      entityId: orderId,
      oldValue: null,
      newValue: { kot_batch_id: batchIns.id, order_item_ids: uniqueIds },
    });

    sendSuccess(res, {
      kot_batch_id: batchIns.id,
      kot_event_id: kotEventId,
      payload,
    });
  });
};
