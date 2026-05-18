import { and, eq } from "drizzle-orm";
import type { getDb } from "../db";
import { kotBatches, orderItems } from "../db/schema";

/** True when the order has at least one active line or a KOT batch (not a bare capture shell). */
export const orderHasPersistedLines = (db: ReturnType<typeof getDb>, orderId: number): boolean => {
  const hasItem = db
    .select({ id: orderItems.id })
    .from(orderItems)
    .where(and(eq(orderItems.orderId, orderId), eq(orderItems.isCancelled, 0)))
    .limit(1)
    .get();
  if (hasItem) {
    return true;
  }
  const hasKot = db
    .select({ id: kotBatches.id })
    .from(kotBatches)
    .where(eq(kotBatches.orderId, orderId))
    .limit(1)
    .get();
  return Boolean(hasKot);
};
