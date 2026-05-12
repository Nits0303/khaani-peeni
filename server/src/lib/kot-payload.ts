import { asc, eq } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { kotBatchItems, kotBatches, orderItemModifiers, orderItems, orders, restaurantTables } from "../db/schema";

type Db = AppDatabase;

export const buildKotItemsPayload = (
  db: Db,
  orderItemIds: number[]
): {
  order_item_id: number;
  item_name_snapshot: string;
  variant_name_snapshot: string;
  quantity: number;
  notes: string | null;
  is_cancelled_line: boolean;
  is_loyalty_reward: boolean;
  modifiers: { modifier_name_snapshot: string; quantity: number }[];
}[] => {
  const out: ReturnType<typeof buildKotItemsPayload> = [];
  for (const oiid of orderItemIds) {
    const it = db.select().from(orderItems).where(eq(orderItems.id, oiid)).get();
    if (!it) {
      continue;
    }
    const mods = db
      .select()
      .from(orderItemModifiers)
      .where(eq(orderItemModifiers.orderItemId, it.id))
      .orderBy(asc(orderItemModifiers.id))
      .all();
    out.push({
      order_item_id: it.id,
      item_name_snapshot: it.itemNameSnapshot,
      variant_name_snapshot: it.variantNameSnapshot,
      quantity: it.quantity,
      notes: it.notes,
      is_cancelled_line: Boolean(it.isCancelled),
      is_loyalty_reward: it.isLoyaltyReward === 1,
      modifiers: mods.map((m) => ({ modifier_name_snapshot: m.modifierNameSnapshot, quantity: m.quantity })),
    });
  }
  return out;
};

export const buildKotSocketPayload = (
  db: Db,
  batchId: number,
  kotEventId: string,
  isCancellation: boolean
): Record<string, unknown> | null => {
  const batch = db.select().from(kotBatches).where(eq(kotBatches.id, batchId)).get();
  if (!batch) {
    return null;
  }
  const orderRow = db.select().from(orders).where(eq(orders.id, batch.orderId)).get();
  if (!orderRow) {
    return null;
  }
  const tableName =
    orderRow.tableId !== null
      ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, orderRow.tableId)).get()
          ?.name ?? null
      : null;
  const links = db
    .select({ orderItemId: kotBatchItems.orderItemId })
    .from(kotBatchItems)
    .where(eq(kotBatchItems.kotBatchId, batchId))
    .all();
  const itemIds = links.map((l) => l.orderItemId);
  const batchesForOrder = db
    .select()
    .from(kotBatches)
    .where(eq(kotBatches.orderId, orderRow.id))
    .orderBy(asc(kotBatches.sentAt), asc(kotBatches.id))
    .all();
  const kot_number = batchesForOrder.findIndex((b) => b.id === batchId) + 1;
  const items = buildKotItemsPayload(db, itemIds);
  return {
    batch: {
      id: batch.id,
      order_id: orderRow.id,
      kot_number,
      kot_event_id: kotEventId,
      sent_at: batch.sentAt,
      sent_by: batch.sentBy,
      order_type: orderRow.orderType,
      order_status: orderRow.status,
      table_id: orderRow.tableId,
      table_name: tableName,
      customer_name: orderRow.customerName,
      customer_phone: orderRow.customerPhone,
      token_number: orderRow.tokenNumber,
      is_cancellation: isCancellation,
      items: items.map((it) => ({
        order_item_id: it.order_item_id,
        item_name: it.is_loyalty_reward ? `${it.item_name_snapshot} (Loyalty)` : it.item_name_snapshot,
        variant_name: it.variant_name_snapshot,
        quantity: it.quantity,
        kitchen_note: it.notes,
        is_cancelled_line: it.is_cancelled_line,
        modifiers: it.modifiers.map((m) => ({ name: m.modifier_name_snapshot, quantity: m.quantity })),
      })),
    },
  };
};
