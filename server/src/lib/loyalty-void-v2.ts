import { and, eq } from "drizzle-orm";
import { getDb } from "../db";
import { customers, loyaltyTransactions, receipts } from "../db/schema";
import { emitToBranch } from "../socket/socket-registry";

export interface LoyaltyVoidOutcome {
  ran: boolean;
  pointsReversed: number;
  pointsRestoredFromRedemption: number;
  wentNegative: boolean;
}

/**
 * Sprint 24 (revision) — reverse the loyalty effects of a voided receipt.
 *
 * - If the receipt earned points: subtract them from the customer (clamped at 0).
 * - If the receipt deducted points (deal redemption): add them back.
 *
 * Idempotent: if a `REVERSE` row already exists for this receipt, we exit immediately so
 * a double-fire doesn't double-adjust the balance. Runs in its own transaction.
 */
export const runLoyaltyReversalForVoidedReceipt = (receiptId: number): LoyaltyVoidOutcome => {
  const db = getDb();
  return db.transaction((tx) => {
    const rec = tx.select().from(receipts).where(eq(receipts.id, receiptId)).get();
    if (!rec) {
      return { ran: false, pointsReversed: 0, pointsRestoredFromRedemption: 0, wentNegative: false };
    }
    if (rec.customerId == null) {
      return { ran: false, pointsReversed: 0, pointsRestoredFromRedemption: 0, wentNegative: false };
    }
    if (rec.loyaltyPointsDeducted <= 0 && rec.loyaltyPointsEarned <= 0) {
      return { ran: false, pointsReversed: 0, pointsRestoredFromRedemption: 0, wentNegative: false };
    }

    const existingReverse = tx
      .select({ id: loyaltyTransactions.id })
      .from(loyaltyTransactions)
      .where(
        and(
          eq(loyaltyTransactions.referenceType, "RECEIPT"),
          eq(loyaltyTransactions.referenceId, receiptId),
          eq(loyaltyTransactions.type, "REVERSE")
        )
      )
      .get();
    if (existingReverse) {
      return { ran: false, pointsReversed: 0, pointsRestoredFromRedemption: 0, wentNegative: false };
    }

    const cust = tx.select().from(customers).where(eq(customers.id, rec.customerId)).get();
    if (!cust) {
      return { ran: false, pointsReversed: 0, pointsRestoredFromRedemption: 0, wentNegative: false };
    }

    let balance = cust.loyaltyPoints;
    let wentNegative = false;
    const branchId = rec.branchId;
    const nowIso = new Date().toISOString();

    if (rec.loyaltyPointsEarned > 0) {
      const next = balance - rec.loyaltyPointsEarned;
      if (next < 0) {
        wentNegative = true;
      }
      balance = Math.max(0, next);
      tx.insert(loyaltyTransactions)
        .values({
          customerId: rec.customerId,
          branchId,
          type: "REVERSE",
          points: rec.loyaltyPointsEarned,
          referenceType: "RECEIPT",
          referenceId: receiptId,
          notes: wentNegative
            ? "Receipt voided — points earned reversed (clamped at 0)"
            : "Receipt voided — points earned reversed",
          createdAt: nowIso,
        })
        .run();
    }
    if (rec.loyaltyPointsDeducted > 0) {
      balance += rec.loyaltyPointsDeducted;
      tx.insert(loyaltyTransactions)
        .values({
          customerId: rec.customerId,
          branchId,
          type: "REVERSE",
          points: rec.loyaltyPointsDeducted,
          referenceType: "RECEIPT",
          referenceId: receiptId,
          notes: "Receipt voided — redeemed points restored",
          createdAt: nowIso,
        })
        .run();
    }

    tx.update(customers)
      .set({ loyaltyPoints: balance, updatedAt: nowIso })
      .where(eq(customers.id, rec.customerId))
      .run();

    try {
      emitToBranch(branchId, "LOYALTY_POINTS_UPDATED", {
        customer_id: rec.customerId,
        new_balance: balance,
      });
    } catch {
      /* ignore — the void itself already succeeded; broadcast is best-effort. */
    }

    return {
      ran: true,
      pointsReversed: rec.loyaltyPointsEarned,
      pointsRestoredFromRedemption: rec.loyaltyPointsDeducted,
      wentNegative,
    };
  });
};
