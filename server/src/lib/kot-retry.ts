import { eq } from "drizzle-orm";
import { getDb, isDatabaseReady } from "../db";
import { kotBatches, orders, restaurantTables } from "../db/schema";
import { buildKotSocketPayload } from "./kot-payload";
import { emitKotSent } from "./order-events";
import { emitToUser, getKitchenDisplaySocketCount } from "../socket/socket-registry";

const processQueuedKotBatches = (): void => {
  if (!isDatabaseReady()) {
    return;
  }
  const db = getDb();
  const queued = db.select().from(kotBatches).where(eq(kotBatches.deliveryStatus, "QUEUED")).all();

  for (const b of queued) {
    if (!b.kotEventId) {
      continue;
    }
    const payload = buildKotSocketPayload(db, b.id, b.kotEventId, Boolean(b.isCancellation));
    if (payload) {
      emitKotSent(payload);
    }
    console.log("[kot-retry] emit attempted for batch", b.id);

    const kitchenOk = getKitchenDisplaySocketCount() > 0;
    const nextRetry = b.retryCount + 1;

    if (kitchenOk) {
      db.update(kotBatches).set({ deliveryStatus: "DELIVERED", retryCount: nextRetry }).where(eq(kotBatches.id, b.id)).run();
    } else if (nextRetry >= 5) {
      db.update(kotBatches).set({ deliveryStatus: "FAILED", retryCount: nextRetry }).where(eq(kotBatches.id, b.id)).run();
      const ord = db.select().from(orders).where(eq(orders.id, b.orderId)).get();
      const tableName =
        ord?.tableId != null
          ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, ord.tableId)).get()?.name ??
            null
          : null;
      const failPayload = {
        orderId: b.orderId,
        order_id: b.orderId,
        orderType: ord?.orderType ?? "ORDER",
        order_type: ord?.orderType,
        tableRef: tableName ?? ord?.customerName ?? "—",
        table_ref: tableName ?? ord?.customerName,
        kot_batch_id: b.id,
        message:
          "Kitchen display unreachable. KOT is queued for retry. If urgent, contact kitchen staff directly.",
      };
      emitToUser(b.sentBy, "KOT_DELIVERY_FAILED", failPayload);
    } else {
      db.update(kotBatches).set({ retryCount: nextRetry }).where(eq(kotBatches.id, b.id)).run();
    }
  }
};

export const startKotRetryScheduler = (): void => {
  setInterval(() => {
    try {
      processQueuedKotBatches();
    } catch (e) {
      console.error("[kot-retry]", e);
    }
  }, 30_000);
};
