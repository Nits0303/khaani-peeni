import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { orders, receipts } from "../db/schema";
import { insertAuditLog } from "./audit-log";
import { invalidateAnalyticsCache } from "./analytics-cache";
import { emitReceiptVoided } from "./order-events";
import { recordSyncEvent } from "./sync-event";

const extractReceiptId = (raw: unknown): number | null => {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const o = raw as Record<string, unknown>;
  const v = o.receipt_id ?? o.receiptId;
  const n = typeof v === "number" ? v : Number.parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? n : null;
};

/**
 * Sprint 18 — after admin picks version A or B for a duplicate-bill conflict, void the non-selected receipt.
 * Receipts table enforces one receipt per order; the losing row must be voided so one canonical receipt remains.
 */
export const voidLosingReceiptForOrderConflict = (input: {
  entityType: string;
  entityId: number;
  selectedVersion: "A" | "B";
  payload: { version_a?: { raw?: unknown }; version_b?: { raw?: unknown } };
  resolvedByUserId: number;
}): { voided_receipt_id: number | null } => {
  if (input.entityType !== "order") {
    return { voided_receipt_id: null };
  }
  const idA = extractReceiptId(input.payload.version_a?.raw);
  const idB = extractReceiptId(input.payload.version_b?.raw);
  if (idA == null || idB == null || idA === idB) {
    return { voided_receipt_id: null };
  }
  const keepId = input.selectedVersion === "A" ? idA : idB;
  const loseId = input.selectedVersion === "A" ? idB : idA;

  const db = getDb();
  const loser = db.select().from(receipts).where(eq(receipts.id, loseId)).get();
  if (!loser || loser.status === "VOID") {
    return { voided_receipt_id: null };
  }
  if (loser.orderId !== input.entityId) {
    return { voided_receipt_id: null };
  }
  const keeper = db.select().from(receipts).where(eq(receipts.id, keepId)).get();
  if (!keeper || keeper.orderId !== input.entityId) {
    return { voided_receipt_id: null };
  }

  const orderRow = db.select().from(orders).where(eq(orders.id, input.entityId)).get();
  if (!orderRow) {
    return { voided_receipt_id: null };
  }

  const now = new Date().toISOString();
  db.update(receipts)
    .set({
      status: "VOID",
      voidedBy: input.resolvedByUserId,
      voidedAt: now,
      voidReason: `Sync conflict resolution — kept receipt #${keepId}`,
    })
    .where(eq(receipts.id, loseId))
    .run();

  const after = db.select().from(receipts).where(eq(receipts.id, loseId)).get();
  insertAuditLog({
    userId: input.resolvedByUserId,
    action: "RECEIPT_VOIDED",
    entityType: "receipt",
    entityId: loseId,
    oldValue: { status: loser.status },
    newValue: { status: "VOID", reason: "CONFLICT_RESOLUTION", kept_receipt_id: keepId },
  });

  emitReceiptVoided({
    receipt_id: loseId,
    order_id: loser.orderId,
    table_id: orderRow.tableId,
  });

  recordSyncEvent({
    eventType: "RECEIPT_VOIDED",
    payload: { receipt_id: loseId, order_id: loser.orderId, reason: "CONFLICT_RESOLUTION" },
    deviceId: "system",
    userId: input.resolvedByUserId,
  });

  invalidateAnalyticsCache();
  return { voided_receipt_id: after?.status === "VOID" ? loseId : null };
};
