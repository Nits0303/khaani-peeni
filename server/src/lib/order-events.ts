import { emitToAll } from "../socket/socket-registry";

export const emitOrderCreated = (payload: {
  order_id: number;
  order_type: string;
  table_id: number | null;
  created_by: number;
}): void => {
  emitToAll("ORDER_CREATED", payload);
};

export const emitOrderStatusChanged = (payload: {
  order_id: number;
  status: string;
  table_id: number | null;
  order_type: string;
}): void => {
  emitToAll("ORDER_STATUS_CHANGED", payload);
};

/** Sprint 18 — socket audit: order marked complete (also sent as ORDER_STATUS_CHANGED). */
export const emitOrderCompleted = (payload: {
  order_id: number;
  table_id: number | null;
  order_type: string;
}): void => {
  emitToAll("ORDER_COMPLETED", payload);
};

/** Sprint 18 — socket audit: lines added to an open order (kitchen + POS). */
export const emitItemAdded = (payload: { order_id: number; order_item_ids: number[] }): void => {
  emitToAll("ITEM_ADDED", payload);
};

export const emitReceiptGenerated = (payload: {
  receipt_id: number;
  order_id: number;
  table_id: number | null;
  total_amount: number;
}): void => {
  emitToAll("RECEIPT_GENERATED", payload);
};

export const emitReceiptRefunded = (payload: {
  receipt_id: number;
  order_id: number;
  table_id: number | null;
  amount_paise: number;
  total_refunded_paise: number;
}): void => {
  emitToAll("RECEIPT_REFUNDED", payload);
};

export const emitReceiptVoided = (payload: {
  receipt_id: number;
  order_id: number;
  table_id: number | null;
}): void => {
  emitToAll("RECEIPT_VOIDED", payload);
};

/** Called when a KOT batch is persisted (Sprint 10); kitchen view listens for real-time inserts. */
export const emitKotSent = (payload: unknown): void => {
  emitToAll("KOT_SENT", payload);
};

/** Whole-order cancellation (Sprint 11) — kitchen removes/dims KOTs for this order. */
export const emitOrderCancelled = (payload: {
  order_id: number;
  table_id: number | null;
  order_type: string;
  customer_name: string | null;
  reason: string | null;
}): void => {
  emitToAll("ORDER_CANCELLED", payload);
};

/** Kitchen signals dishes are ready at the pass; wait staff still mark the order complete in Orders. */
export const emitFoodReadyAtPass = (payload: {
  order_id: number;
  order_type: string;
  table_name: string | null;
  customer_name: string | null;
  token_number: number | null;
}): void => {
  emitToAll("FOOD_READY_AT_PASS", payload);
};
