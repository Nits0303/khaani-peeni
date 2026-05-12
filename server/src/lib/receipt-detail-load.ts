import { asc, eq } from "drizzle-orm";
import type { AppDatabase } from "../db";
import {
  customers,
  discounts,
  kotBatchItems,
  kotBatches,
  orderItemModifiers,
  orderItems,
  orders,
  outletConfig,
  paymentModes,
  receiptVersions,
  receipts,
  restaurantTables,
  users,
} from "../db/schema";
import { lineTotalFromParts } from "../../../shared/src/billing-calc";

type OutletRow = typeof outletConfig.$inferSelect;

type Tx = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

export const snakeReceipt = (r: typeof receipts.$inferSelect) => ({
  id: r.id,
  receipt_number: r.receiptNumber,
  order_id: r.orderId,
  customer_id: r.customerId,
  version: r.version,
  status: r.status,
  payment_status: r.paymentStatus,
  payment_mode_id: r.paymentModeId,
  subtotal: r.subtotal,
  tax_amount: r.taxAmount,
  discount_amount: r.discountAmount,
  discount_type: r.discountType,
  discount_value: r.discountValue,
  coupon_code: r.couponCode,
  loyalty_points_deducted: r.loyaltyPointsDeducted,
  loyalty_points_earned: r.loyaltyPointsEarned,
  additional_charges_amount: r.additionalChargesAmount,
  round_off_amount: r.roundOffAmount,
  total_amount: r.totalAmount,
  billed_by: r.billedBy,
  billed_at: r.billedAt,
  reopened_by: r.reopenedBy,
  reopened_at: r.reopenedAt,
  voided_by: r.voidedBy,
  voided_at: r.voidedAt,
  void_reason: r.voidReason,
  branch_id: r.branchId,
  created_at: r.createdAt,
});

export const resolvePredefinedDiscountId = (
  tx: Tx,
  receiptRow: typeof receipts.$inferSelect,
  orderType: string
): number | null => {
  if (receiptRow.couponCode) {
    return null;
  }
  const dt = receiptRow.discountType;
  if (dt !== "PERCENTAGE" && dt !== "FLAT") {
    return null;
  }
  if (receiptRow.discountValue == null) {
    return null;
  }
  const rows = tx
    .select()
    .from(discounts)
    .where(eq(discounts.isActive, 1))
    .all();
  for (const d of rows) {
    if (d.discountType !== dt || d.value !== receiptRow.discountValue) {
      continue;
    }
    if (d.appliesTo !== "ALL" && d.appliesTo !== orderType) {
      continue;
    }
    return d.id;
  }
  return null;
};

export const loadReceiptPrintLines = (
  tx: Tx,
  orderId: number
): {
  item_name: string;
  variant_name: string;
  qty: number;
  unit_price_paise: number;
  line_total_paise: number;
  is_taxable: boolean;
  is_loyalty_reward: boolean;
  modifiers: { name: string; qty: number; price_each_paise: number }[];
}[] => {
  const ois = tx.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id)).all();
  const out: {
    item_name: string;
    variant_name: string;
    qty: number;
    unit_price_paise: number;
    line_total_paise: number;
    is_taxable: boolean;
    is_loyalty_reward: boolean;
    modifiers: { name: string; qty: number; price_each_paise: number }[];
  }[] = [];
  for (const it of ois) {
    if (it.isCancelled) {
      continue;
    }
    const mods = tx.select().from(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, it.id)).all();
    const lineTotal = lineTotalFromParts(
      it.priceSnapshot,
      it.quantity,
      mods.map((m) => ({ price_snapshot: m.priceSnapshot, quantity: m.quantity }))
    );
    const unitBase = it.priceSnapshot + mods.reduce((s, m) => s + m.priceSnapshot * m.quantity, 0);
    out.push({
      item_name: it.itemNameSnapshot,
      variant_name: it.variantNameSnapshot,
      qty: it.quantity,
      unit_price_paise: unitBase,
      line_total_paise: lineTotal,
      is_taxable: it.isTaxableSnapshot === 1,
      is_loyalty_reward: it.isLoyaltyReward === 1,
      modifiers: mods.map((m) => ({
        name: m.modifierNameSnapshot,
        qty: m.quantity,
        price_each_paise: m.priceSnapshot,
      })),
    });
  }
  return out;
};

export const loadKotBatchGroups = (
  tx: Tx,
  orderId: number
): { batch_id: number; sent_at: string; order_item_ids: number[] }[] => {
  const batches = tx.select().from(kotBatches).where(eq(kotBatches.orderId, orderId)).orderBy(asc(kotBatches.sentAt)).all();
  return batches.map((b) => {
    const links = tx.select().from(kotBatchItems).where(eq(kotBatchItems.kotBatchId, b.id)).all();
    return {
      batch_id: b.id,
      sent_at: b.sentAt,
      order_item_ids: links.map((l) => l.orderItemId),
    };
  });
};

export const loadVersionRows = (
  tx: Tx,
  receiptId: number,
  includeSnapshots: boolean
): { version_number: number; locked_at: string; locked_by_name: string | null; snapshot_json?: unknown }[] => {
  const vers = tx
    .select()
    .from(receiptVersions)
    .where(eq(receiptVersions.receiptId, receiptId))
    .orderBy(asc(receiptVersions.versionNumber))
    .all();
  return vers.map((v) => {
    const u = tx.select({ name: users.name }).from(users).where(eq(users.id, v.lockedBy)).get();
    const base: { version_number: number; locked_at: string; locked_by_name: string | null; snapshot_json?: unknown } =
      {
        version_number: v.versionNumber,
        locked_at: v.lockedAt,
        locked_by_name: u?.name ?? null,
      };
    if (includeSnapshots) {
      try {
        base.snapshot_json = JSON.parse(v.snapshotJson) as unknown;
      } catch {
        base.snapshot_json = null;
      }
    }
    return base;
  });
};

export const loadUserName = (tx: Tx, id: number | null): string | null => {
  if (id == null) {
    return null;
  }
  return tx.select({ name: users.name }).from(users).where(eq(users.id, id)).get()?.name ?? null;
};

export const loadTableName = (tx: Tx, tableId: number | null): string | null => {
  if (tableId == null) {
    return null;
  }
  return tx.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, tableId)).get()
    ?.name ?? null;
};

export const loadCustomerName = (tx: Tx, orderRow: typeof orders.$inferSelect): string | null => {
  if (orderRow.customerName) {
    return orderRow.customerName;
  }
  if (orderRow.customerId == null) {
    return null;
  }
  const c = tx.select({ name: customers.name }).from(customers).where(eq(customers.id, orderRow.customerId)).get();
  return c?.name ?? null;
};

type SnapshotMod = { modifier_name_snapshot?: string; price_snapshot?: number; quantity?: number };
type SnapshotEntry = { order_item: Record<string, unknown>; modifiers?: SnapshotMod[] };

/** Build thermal print payload from a receipt_versions.snapshot_json row (admin superseded version print). */
export const buildPrintPayloadFromSnapshotJson = (
  snapshotJson: string,
  outlet: OutletRow,
  orderRow: typeof orders.$inferSelect,
  tableName: string | null,
  creatorName: string | null,
  billerName: string | null,
  invoiceStateLabel: string | null
): {
  receipt_number: string;
  invoice_state_label: string | null;
  outlet: {
    shop_name: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    gstin: string | null;
    fssai_number: string | null;
    currency_symbol: string;
    currency_code: string;
    tax_mode: string;
    gst_rate: number;
  };
  order: {
    id: number;
    order_type: string;
    table_name: string | null;
    customer_name: string | null;
    token_number: number | null;
  };
  lines: {
    item_name: string;
    variant_name: string;
    qty: number;
    unit_price_paise: number;
    line_total_paise: number;
    is_taxable: boolean;
    modifiers: { name: string; qty: number; price_each_paise: number }[];
  }[];
  calc: {
    subtotal_paise: number;
    discount_amount_paise: number;
    tax_amount_paise: number;
    gst_percent_display: number;
    additional_charges_amount_paise: number;
    charge_breakdown: { id: number; name: string; amount_paise: number }[];
    round_off_paise: number;
    final_total_paise: number;
  };
  discount_label: string | null;
  payment_mode_name: string;
  payment_status: string;
  served_by_name: string | null;
  billed_by_name: string | null;
} => {
  const snap = JSON.parse(snapshotJson) as {
    receipt: Record<string, unknown>;
    order_items?: SnapshotEntry[];
    payment_mode_name?: string | null;
  };
  const r = snap.receipt;
  const lines: {
    item_name: string;
    variant_name: string;
    qty: number;
    unit_price_paise: number;
    line_total_paise: number;
    is_taxable: boolean;
    modifiers: { name: string; qty: number; price_each_paise: number }[];
  }[] = [];

  for (const entry of snap.order_items ?? []) {
    const it = entry.order_item;
    if (Number(it.is_cancelled) === 1) {
      continue;
    }
    const mods = entry.modifiers ?? [];
    const qty = Number(it.quantity ?? 0);
    const priceSnap = Number(it.price_snapshot ?? 0);
    const lineTotal = lineTotalFromParts(
      priceSnap,
      qty,
      mods.map((m) => ({ price_snapshot: Number(m.price_snapshot ?? 0), quantity: Number(m.quantity ?? 0) }))
    );
    const unitBase = priceSnap + mods.reduce((s, m) => s + Number(m.price_snapshot ?? 0) * Number(m.quantity ?? 0), 0);
    lines.push({
      item_name: String(it.item_name_snapshot ?? ""),
      variant_name: String(it.variant_name_snapshot ?? ""),
      qty,
      unit_price_paise: unitBase,
      line_total_paise: lineTotal,
      is_taxable: Number(it.is_taxable_snapshot) === 1,
      modifiers: mods.map((m) => ({
        name: String(m.modifier_name_snapshot ?? ""),
        qty: Number(m.quantity ?? 0),
        price_each_paise: Number(m.price_snapshot ?? 0),
      })),
    });
  }

  const addCharges = Number(r.additional_charges_amount ?? 0);
  return {
    receipt_number: String(r.receipt_number ?? ""),
    invoice_state_label: invoiceStateLabel,
    outlet: {
      shop_name: outlet.shopName,
      address: outlet.address,
      phone: outlet.phone,
      email: outlet.email,
      gstin: outlet.gstin,
      fssai_number: outlet.fssaiNumber,
      currency_symbol: outlet.currencySymbol,
      currency_code: outlet.currencyCode,
      tax_mode: outlet.taxMode,
      gst_rate: outlet.gstRate,
    },
    order: {
      id: orderRow.id,
      order_type: orderRow.orderType,
      table_name: tableName,
      customer_name: orderRow.customerName,
      token_number: orderRow.tokenNumber,
    },
    lines,
    calc: {
      subtotal_paise: Number(r.subtotal ?? 0),
      discount_amount_paise: Number(r.discount_amount ?? 0),
      tax_amount_paise: Number(r.tax_amount ?? 0),
      gst_percent_display: outlet.gstRate / 100,
      additional_charges_amount_paise: addCharges,
      charge_breakdown:
        addCharges > 0 ? [{ id: 0, name: "Additional charges", amount_paise: addCharges }] : [],
      round_off_paise: Number(r.round_off_amount ?? 0),
      final_total_paise: Number(r.total_amount ?? 0),
    },
    discount_label: r.coupon_code ? String(r.coupon_code) : null,
    payment_mode_name: String(snap.payment_mode_name ?? "—"),
    payment_status: String(r.payment_status ?? "NOT_PAID"),
    served_by_name: creatorName,
    billed_by_name: billerName,
  };
};
