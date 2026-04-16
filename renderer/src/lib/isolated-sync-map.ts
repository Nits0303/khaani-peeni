import { pushIsolatedEvent } from "@renderer/lib/isolated-sync-buffer";

const asRec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : null;

/** Sprint 18 — best-effort mapping from successful API responses to reconcile event types. */
export const recordIsolatedMutationFromApi = (
  path: string,
  method: string,
  responseData: unknown
): void => {
  const d = asRec(responseData);
  if (!d) {
    return;
  }
  const orderId = (v: unknown): number | null => {
    const o = asRec(v);
    const id = o?.id ?? o?.order_id ?? o?.orderId;
    const n = typeof id === "number" ? id : Number.parseInt(String(id ?? ""), 10);
    return Number.isFinite(n) ? n : null;
  };

  if (method === "POST" && path === "/api/orders") {
    const oid = orderId(d.order) ?? orderId(d);
    if (oid != null) {
      pushIsolatedEvent("ORDER_CREATED", { order_id: oid });
    }
    return;
  }
  const itemsM = path.match(/^\/api\/orders\/(\d+)\/items$/);
  if (method === "POST" && itemsM) {
    const oid = Number.parseInt(itemsM[1]!, 10);
    if (Number.isFinite(oid)) {
      pushIsolatedEvent("ITEM_ADDED", { order_id: oid, order_item_ids: d.order_item_ids ?? [] });
    }
    return;
  }
  const kotM = path.match(/^\/api\/orders\/(\d+)\/kot$/);
  if (method === "POST" && kotM) {
    const oid = Number.parseInt(kotM[1]!, 10);
    if (Number.isFinite(oid)) {
      pushIsolatedEvent("KOT_SENT", { order_id: oid });
    }
    return;
  }
  const statusM = path.match(/^\/api\/orders\/(\d+)\/status$/);
  if (method === "PUT" && statusM) {
    const oid = Number.parseInt(statusM[1]!, 10);
    const st = typeof d.status === "string" ? d.status : String(asRec(d.order)?.status ?? "");
    if (Number.isFinite(oid) && st) {
      pushIsolatedEvent("ORDER_STATUS_CHANGED", { order_id: oid, status: st });
      if (st === "COMPLETED") {
        pushIsolatedEvent("ORDER_COMPLETED", { order_id: oid });
      }
    }
    return;
  }
  const billM = path.match(/^\/api\/orders\/(\d+)\/bill$/);
  if (method === "POST" && billM) {
    const oid = Number.parseInt(billM[1]!, 10);
    const rec = asRec(d.receipt);
    const rid = rec?.id ?? d.receipt_id;
    const rn = typeof rid === "number" ? rid : Number.parseInt(String(rid ?? ""), 10);
    if (Number.isFinite(oid) && Number.isFinite(rn)) {
      pushIsolatedEvent("RECEIPT_GENERATED", {
        order_id: oid,
        receipt_id: rn,
      });
    }
  }
};
