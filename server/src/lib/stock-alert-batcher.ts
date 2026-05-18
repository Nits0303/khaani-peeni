import { getDb } from "../db";
import { notificationBatchConfig } from "../db/schema/notification-preferences";
import { emitToAll, emitToBranch } from "../socket/socket-registry";
import { getNotificationBatchConfig } from "./notification-preferences-cache";

export type LowStockAlertPayload = {
  ingredient_id: number;
  ingredient_name: string;
  ingredientName: string;
  current_stock: number;
  currentStock: number;
  threshold: number;
  low_stock_threshold: number;
  unit: string;
};

const queues = new Map<string, Map<number, LowStockAlertPayload>>();
const timers = new Map<string, ReturnType<typeof setInterval>>();

const flushBranchQueue = (branchId: string): void => {
  const q = queues.get(branchId);
  if (!q || q.size === 0) {
    return;
  }
  const ingredients = [...q.values()];
  q.clear();
  emitToBranch(branchId, "LOW_STOCK_ALERT_BATCH", { ingredients });
};

const stopTimer = (branchId: string): void => {
  const t = timers.get(branchId);
  if (t) {
    clearInterval(t);
    timers.delete(branchId);
  }
};

export const refreshStockBatchTimerForBranch = (branchId: string): void => {
  stopTimer(branchId);
  const cfg = getNotificationBatchConfig(branchId);
  if (!cfg.stock_batching_enabled) {
    const q = queues.get(branchId);
    if (q && q.size > 0) {
      for (const payload of q.values()) {
        emitToBranch(branchId, "LOW_STOCK_ALERT", payload);
      }
      q.clear();
    }
    return;
  }
  const minutes = Math.min(120, Math.max(5, cfg.stock_batch_interval_minutes));
  const ms = minutes * 60 * 1000;
  timers.set(
    branchId,
    setInterval(() => {
      flushBranchQueue(branchId);
    }, ms)
  );
};

export const emitLowStockAlert = (branchId: string | undefined, payload: LowStockAlertPayload): void => {
  if (!branchId) {
    emitToAll("LOW_STOCK_ALERT", payload);
    return;
  }
  const cfg = getNotificationBatchConfig(branchId);
  if (!cfg.stock_batching_enabled) {
    emitToBranch(branchId, "LOW_STOCK_ALERT", payload);
    return;
  }
  let q = queues.get(branchId);
  if (!q) {
    q = new Map();
    queues.set(branchId, q);
  }
  q.set(payload.ingredient_id, payload);
  if (!timers.has(branchId)) {
    refreshStockBatchTimerForBranch(branchId);
  }
};

/** Call after migrations / server boot for branches with batching enabled. */
export const initStockBatchTimers = (): void => {
  const db = getDb();
  const rows = db.select().from(notificationBatchConfig).all();
  for (const row of rows) {
    if (row.stockBatchingEnabled === 1) {
      refreshStockBatchTimerForBranch(row.branchId);
    }
  }
};
