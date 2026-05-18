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

/** Sprint 29 — item dragged between kitchen cards in Kitchen Display. */
export const emitKotRedistributed = (payload: {
  branch_id?: string | null;
  kot_batch_item_id: number;
  from_kitchen_id: number | null;
  to_kitchen_id: number;
  order_id: number;
  item_name: string;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "KOT_REDISTRIBUTED", payload);
    return;
  }
  emitToAll("KOT_REDISTRIBUTED", payload);
};

/** Sprint 29 — single line marked cooked on Kitchen Display. */
export const emitKotItemCooked = (payload: {
  branch_id?: string | null;
  kot_batch_item_id: number;
  kitchen_id: number | null;
  order_id: number;
  unmarked?: boolean;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "KOT_ITEM_COOKED", payload);
    return;
  }
  emitToAll("KOT_ITEM_COOKED", payload);
};

/** Sprint 29 — every kot_batch_item for an order has cooked_at set. */
export const emitAllItemsCooked = (payload: {
  branch_id?: string | null;
  order_id: number;
  table_id: number | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "ALL_ITEMS_COOKED", payload);
    return;
  }
  emitToAll("ALL_ITEMS_COOKED", payload);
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
  order_item_id?: number;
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

/**
 * Sprint 26 — primary "merge group changed" event for unmerge / auto-unmerge flows.
 * `affected_table_ids` is the full list of table ids whose canvas state may need to
 * refresh (the removed table(s) + the anchor for the kept order).
 */
export const emitTablesUnmerged = (payload: {
  merge_id: number;
  affected_table_ids: number[];
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "TABLES_UNMERGED", payload);
    return;
  }
  emitToAll("TABLES_UNMERGED", payload);
};

/**
 * Sprint 27 — Simple table transfer. An active order kept its id but moved
 * from `source_table_id` (now empty) to `destination_table_id` (now occupied).
 * The Orders + Infrastructure canvases use this to recolour both tables.
 */
export const emitTableTransferred = (payload: {
  order_id: number;
  source_table_id: number;
  destination_table_id: number;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "TABLE_TRANSFERRED", payload);
    return;
  }
  emitToAll("TABLE_TRANSFERRED", payload);
};

/**
 * Sprint 27 — Order-merge transfer (Flow 2). Items from `absorbed_order_id`
 * were moved into `order_id`, both tables are now a merge group, and the
 * absorbed order was soft-cancelled. Clients refresh merge-groups + orders
 * and recolour both tables to the merged-violet.
 */
export const emitTableTransferMerged = (payload: {
  merge_id: number;
  table_ids: number[];
  order_id: number;
  absorbed_order_id: number;
  branch_id?: string | null;
}): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "TABLE_TRANSFER_MERGED", payload);
    return;
  }
  emitToAll("TABLE_TRANSFER_MERGED", payload);
};

/**
 * Sprint 28 — fired after any change to the multi-kitchen registry (create,
 * update, deactivate, reactivate, delete, mode switch, staff assignment, or
 * item bulk-assignment). Business Configuration + Menu + Kitchen display
 * screens listen for this and refresh their kitchen-derived caches.
 */
export const emitKitchenUpdated = (payload: {
  branch_id?: string | null;
} & Record<string, unknown>): void => {
  if (payload.branch_id) {
    emitToBranch(payload.branch_id, "KITCHEN_UPDATED", payload);
    return;
  }
  emitToAll("KITCHEN_UPDATED", payload);
};
