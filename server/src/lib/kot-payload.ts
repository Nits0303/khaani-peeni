import { and, asc, eq } from "drizzle-orm";
import type { AppDatabase } from "../db";
import {
  kitchens,
  kotBatchItems,
  kotBatches,
  mergedTableMembers,
  mergedTables,
  orderItemModifiers,
  orderItems,
  orders,
  restaurantTables,
} from "../db/schema";

type Db = AppDatabase;

export const buildKotItemsPayload = (
  db: Db,
  batchId: number,
  orderItemIds: number[]
): {
  kot_batch_item_id: number;
  order_item_id: number;
  item_name_snapshot: string;
  variant_name_snapshot: string;
  quantity: number;
  notes: string | null;
  is_cancelled_line: boolean;
  is_loyalty_reward: boolean;
  cooked_at: string | null;
  modifiers: { modifier_name_snapshot: string; quantity: number }[];
}[] => {
  const out: ReturnType<typeof buildKotItemsPayload> = [];
  for (const oiid of orderItemIds) {
    const link = db
      .select()
      .from(kotBatchItems)
      .where(and(eq(kotBatchItems.kotBatchId, batchId), eq(kotBatchItems.orderItemId, oiid)))
      .get();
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
      kot_batch_item_id: link?.id ?? 0,
      order_item_id: it.id,
      item_name_snapshot: it.itemNameSnapshot,
      variant_name_snapshot: it.variantNameSnapshot,
      quantity: it.quantity,
      notes: it.notes,
      is_cancelled_line: Boolean(it.isCancelled),
      is_loyalty_reward: it.isLoyaltyReward === 1,
      cooked_at: link?.cookedAt ?? null,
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
  // Sprint 26 — for orders that own an active merge group, the KOT header reads the full
  // composite name "Table A + B + C". Falls back to the single-table name otherwise.
  const activeMerge = db
    .select({ id: mergedTables.id })
    .from(mergedTables)
    .where(and(eq(mergedTables.orderId, orderRow.id), eq(mergedTables.isActive, 1)))
    .get();
  let tableName: string | null = null;
  if (activeMerge) {
    const memberNames = db
      .select({ name: restaurantTables.name })
      .from(mergedTableMembers)
      .innerJoin(restaurantTables, eq(mergedTableMembers.tableId, restaurantTables.id))
      .where(eq(mergedTableMembers.mergeId, activeMerge.id))
      .orderBy(asc(mergedTableMembers.id))
      .all();
    if (memberNames.length > 0) {
      tableName = memberNames.map((r) => r.name).join(" + ");
    }
  }
  if (tableName === null) {
    tableName =
      orderRow.tableId !== null
        ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, orderRow.tableId)).get()
            ?.name ?? null
        : null;
  }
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
  const items = buildKotItemsPayload(db, batchId, itemIds);
  // Sprint 28 — route metadata for the kitchen-display filter and KOT print header.
  let kitchenName: string | null = null;
  if (batch.kitchenId != null) {
    const k = db
      .select({ name: kitchens.name })
      .from(kitchens)
      .where(eq(kitchens.id, batch.kitchenId))
      .get();
    kitchenName = k?.name ?? null;
  }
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
      // Sprint 27 follow-up — newly-sent batches always start as "not started"
      // (NULL), even when the order is already IN_PROCESS from an earlier batch.
      // The kitchen view uses this field, not order_status, to decide if a card
      // shows the "Mark in process" button.
      kitchen_started_at: batch.kitchenStartedAt ?? null,
      table_id: orderRow.tableId,
      table_name: tableName,
      customer_name: orderRow.customerName,
      customer_phone: orderRow.customerPhone,
      token_number: orderRow.tokenNumber,
      is_cancellation: isCancellation,
      kitchen_id: batch.kitchenId ?? null,
      kitchen_name: kitchenName,
      branch_id: orderRow.branchId,
      items: items.map((it) => ({
        kot_batch_item_id: it.kot_batch_item_id,
        order_item_id: it.order_item_id,
        item_name: it.is_loyalty_reward ? `${it.item_name_snapshot} (Loyalty)` : it.item_name_snapshot,
        variant_name: it.variant_name_snapshot,
        quantity: it.quantity,
        kitchen_note: it.notes,
        is_cancelled_line: it.is_cancelled_line,
        cooked_at: it.cooked_at,
        modifiers: it.modifiers.map((m) => ({ name: m.modifier_name_snapshot, quantity: m.quantity })),
      })),
    },
  };
};
