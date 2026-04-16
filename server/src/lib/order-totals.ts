import { and, eq } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { orderItemModifiers, orderItems } from "../db/schema";

export const orderTotalsSummary = (
  db: AppDatabase,
  orderId: number
): { total_paise: number; line_count: number } => {
  const items = db
    .select()
    .from(orderItems)
    .where(and(eq(orderItems.orderId, orderId), eq(orderItems.isCancelled, 0)))
    .all();
  let total = 0;
  for (const it of items) {
    total += it.priceSnapshot * it.quantity;
    const mods = db.select().from(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, it.id)).all();
    for (const m of mods) {
      total += m.priceSnapshot * m.quantity;
    }
  }
  return { total_paise: total, line_count: items.length };
};

export const orderTotalPaise = (db: AppDatabase, orderId: number): number =>
  orderTotalsSummary(db, orderId).total_paise;
