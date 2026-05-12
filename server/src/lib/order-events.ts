import { emitToAll, emitToBranch } from "../socket/socket-registry";

export const emitOrderCreated = (payload: {
  order_id: number;
  order_type: string;
  table_id: number | null;
  created_by: number;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "ORDER_CREATED", payload);
    return;
  }
  emitToAll("ORDER_CREATED", payload);
};

export const emitOrderStatusChanged = (payload: {
  order_id: number;
  status: string;
  table_id: number | null;
  order_type: string;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "ORDER_STATUS_CHANGED", payload);
    return;
  }
  emitToAll("ORDER_STATUS_CHANGED", payload);
};

/** Sprint 18 — socket audit: order marked complete (also sent as ORDER_STATUS_CHANGED). */
export const emitOrderCompleted = (payload: {
  order_id: number;
  table_id: number | null;
  order_type: string;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "ORDER_COMPLETED", payload);
    return;
  }
  emitToAll("ORDER_COMPLETED", payload);
};

/** Sprint 18 — socket audit: lines added to an open order (kitchen + POS). */
export const emitItemAdded = (payload: {
  order_id: number;
  order_item_ids: number[];
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "ITEM_ADDED", payload);
    return;
  }
  emitToAll("ITEM_ADDED", payload);
};

export const emitReceiptGenerated = (payload: {
  receipt_id: number;
  order_id: number;
  table_id: number | null;
  total_amount: number;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "RECEIPT_GENERATED", payload);
    return;
  }
  emitToAll("RECEIPT_GENERATED", payload);
};

export const emitReceiptRefunded = (payload: {
  receipt_id: number;
  order_id: number;
  table_id: number | null;
  amount_paise: number;
  total_refunded_paise: number;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "RECEIPT_REFUNDED", payload);
    return;
  }
  emitToAll("RECEIPT_REFUNDED", payload);
};

export const emitReceiptVoided = (payload: {
  receipt_id: number;
  order_id: number;
  table_id: number | null;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "RECEIPT_VOIDED", payload);
    return;
  }
  emitToAll("RECEIPT_VOIDED", payload);
};

/** Called when a KOT batch is persisted (Sprint 10); kitchen view listens for real-time inserts. */
export const emitKotSent = (payload: { branch_id?: string | null } & Record<string, unknown>): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "KOT_SENT", payload);
    return;
  }
  emitToAll("KOT_SENT", payload);
};

/** Whole-order cancellation (Sprint 11) — kitchen removes/dims KOTs for this order. */
export const emitOrderCancelled = (payload: {
  order_id: number;
  table_id: number | null;
  order_type: string;
  customer_name: string | null;
  reason: string | null;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "ORDER_CANCELLED", payload);
    return;
  }
  emitToAll("ORDER_CANCELLED", payload);
};

/** Kitchen signals dishes are ready at the pass; wait staff still mark the order complete in Orders. */
export const emitFoodReadyAtPass = (payload: {
  order_id: number;
  order_type: string;
  table_name: string | null;
  customer_name: string | null;
  token_number: number | null;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "FOOD_READY_AT_PASS", payload);
    return;
  }
  emitToAll("FOOD_READY_AT_PASS", payload);
};

export const emitInfrastructureUpdated = (
  payload: ({ branch_id?: string | null } & Record<string, unknown>) = {}
): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "INFRASTRUCTURE_UPDATED", payload);
    return;
  }
  emitToAll("INFRASTRUCTURE_UPDATED", payload);
};

export const emitBanquetUpdated = (payload: { banquet_id: number } & Record<string, unknown>): void => {
  if (typeof payload.branch_id === "string") {
    emitToBranch(payload.branch_id, "BANQUET_UPDATED", payload);
    return;
  }
  emitToAll("BANQUET_UPDATED", payload);
};

export const emitTablesMerged = (payload: {
  merge_id: number;
  order_id: number;
  table_ids: number[];
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "TABLES_MERGED", payload);
    return;
  }
  emitToAll("TABLES_MERGED", payload);
};

export const emitTablesDetached = (payload: {
  merge_id: number;
  table_id: number;
  dissolved: boolean;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "TABLES_DETACHED", payload);
    return;
  }
  emitToAll("TABLES_DETACHED", payload);
};
