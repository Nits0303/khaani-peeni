import { Router } from "express";
import type { Request, Response } from "express";
import { and, asc, eq } from "drizzle-orm";
import {
  computeBilling,
  lineTotalFromParts,
  type AdditionalChargeCalcInput,
  type BillingLineInput,
  type PredefinedDiscountCalcInput,
} from "../../../shared/src/billing-calc";
import { getDb, getSqlite } from "../db";
import {
  additionalCharges,
  customers,
  discounts,
  orderItemModifiers,
  orderItems,
  orders,
  outletConfig,
  paymentModes,
  receiptNotes,
  receiptRefunds,
  receiptVersions,
  receipts,
  roles,
  users,
} from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { runLoyaltyReversalForVoidedReceipt } from "../lib/loyalty-void-v2";
import {
  buildPrintPayloadFromSnapshotJson,
  loadCustomerName,
  loadKotBatchGroups,
  loadReceiptPrintLines,
  loadTableName,
  loadUserName,
  loadVersionRows,
  resolvePredefinedDiscountId,
  snakeReceipt,
} from "../lib/receipt-detail-load";
import { invalidateAnalyticsCache } from "../lib/analytics-cache";
import { emitReceiptRefunded, emitReceiptVoided } from "../lib/order-events";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { outletLocalDateString } from "../lib/outlet-time";

const router = Router();

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const roleNameForUser = (userId: number): string | null => {
  const db = getDb();
  const row = db
    .select({ name: roles.name })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(eq(users.id, userId))
    .get();
  return row?.name ?? null;
};

const isAdminRole = (req: Request): boolean => {
  const uid = getUserId(req);
  if (uid === null) {
    return false;
  }
  return roleNameForUser(uid) === "Admin";
};

/** Waiter-style scope: has receipts access but not invoice print (cashier/admin have print). */
const restrictReceiptsToOwnOrders = (req: Request): boolean => {
  const p = req.auth?.permissions ?? [];
  return p.includes("ACCESS_RECEIPTS") && !p.includes("CAN_PRINT_INVOICE");
};

const canSeeReceiptVersionHistory = (req: Request): boolean => {
  const p = req.auth?.permissions ?? [];
  return p.includes("CAN_PRINT_INVOICE") || p.includes("CAN_MANAGE_ROLES");
};

const canSeeVersionSnapshots = (req: Request): boolean => {
  return (req.auth?.permissions ?? []).includes("CAN_MANAGE_ROLES");
};

const canSeeInternalReceiptNotes = (req: Request): boolean => {
  const p = req.auth?.permissions ?? [];
  return p.includes("CAN_PRINT_INVOICE") || p.includes("CAN_MANAGE_ROLES");
};

const nowIso = (): string => new Date().toISOString();

const appliesChargeToOrder = (applyTo: string, orderType: string): boolean =>
  applyTo === "ALL" || applyTo === orderType;

const clampDateRangeInclusive = (from: string, to: string, maxDays: number): { from: string; to: string } => {
  let df = new Date(`${from}T00:00:00Z`);
  let dt = new Date(`${to}T00:00:00Z`);
  if (df > dt) {
    const t = df;
    df = dt;
    dt = t;
  }
  const spanDays = Math.floor((dt.getTime() - df.getTime()) / 86400000) + 1;
  if (spanDays > maxDays) {
    df = new Date(dt.getTime() - (maxDays - 1) * 86400000);
  }
  return { from: df.toISOString().slice(0, 10), to: dt.toISOString().slice(0, 10) };
};

const defaultTodayRange = (tz: string): { from: string; to: string } => {
  const t = outletLocalDateString(tz);
  return { from: t, to: t };
};

const assertReceiptAccess = (
  req: Request,
  res: Response,
  orderCreatedBy: number
): boolean => {
  if (!restrictReceiptsToOwnOrders(req)) {
    return true;
  }
  const uid = getUserId(req);
  if (uid === null || uid !== orderCreatedBy) {
    sendError(res, 403, "FORBIDDEN", "You can only view receipts for orders you created.");
    return false;
  }
  return true;
};

const loadOutlet = () => getDb().select().from(outletConfig).limit(1).get();

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_RECEIPTS")) {
    return;
  }
  const outlet = loadOutlet();
  const activeBranch = req.branch;
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet configuration is missing.");
    return;
  }
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const tz = outlet.timezone ?? "UTC";
  const maxDays = isAdminRole(req) ? 365 : 31;

  const searchRaw = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const orderTypeQ = typeof req.query.order_type === "string" ? req.query.order_type.trim().toUpperCase() : "";
  const paymentStatusQ = typeof req.query.payment_status === "string" ? req.query.payment_status.trim().toUpperCase() : "";
  const statusQ = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
  const dateFromQ = typeof req.query.date_from === "string" ? req.query.date_from.trim() : "";
  const dateToQ = typeof req.query.date_to === "string" ? req.query.date_to.trim() : "";

  let range = defaultTodayRange(tz);
  if (dateFromQ && dateToQ && /^\d{4}-\d{2}-\d{2}$/.test(dateFromQ) && /^\d{4}-\d{2}-\d{2}$/.test(dateToQ)) {
    range = clampDateRangeInclusive(dateFromQ, dateToQ, maxDays);
  }

  const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? "25"), 10) || 25));
  const offset = (page - 1) * limit;

  const sqlite = getSqlite();
  const params: unknown[] = [branchId, range.from, range.to];
  const where: string[] = ["r.branch_id = ?", "date(r.created_at) >= ?", "date(r.created_at) <= ?"];

  if (orderTypeQ && ["DINE_IN", "TAKEAWAY", "DELIVERY"].includes(orderTypeQ)) {
    where.push("o.order_type = ?");
    params.push(orderTypeQ);
  }
  if (paymentStatusQ === "PAID" || paymentStatusQ === "NOT_PAID") {
    where.push("r.payment_status = ?");
    params.push(paymentStatusQ);
  }
  if (statusQ === "LOCKED" || statusQ === "VOID") {
    where.push("r.status = ?");
    params.push(statusQ);
  } else {
    where.push("r.status != 'VOID'");
  }

  const uid = getUserId(req);
  if (restrictReceiptsToOwnOrders(req) && uid != null) {
    where.push("o.created_by = ?");
    params.push(uid);
  }

  if (searchRaw.length > 0) {
    const cleaned = searchRaw.replace(/%/g, "").replace(/_/g, "");
    if (cleaned.length > 0) {
      const term = `%${cleaned}%`;
      where.push(`(
      r.receipt_number LIKE ?
      OR CAST(o.id AS TEXT) LIKE ?
      OR IFNULL(o.customer_name, '') LIKE ?
      OR IFNULL(t.name, '') LIKE ?
      OR IFNULL(c.name, '') LIKE ?
    )`);
      params.push(term, term, term, term, term);
    }
  }

  const whereSql = where.join(" AND ");
  const countRow = sqlite
    .prepare(
      `SELECT COUNT(*) as c
       FROM receipts r
       INNER JOIN orders o ON o.id = r.order_id
       LEFT JOIN restaurant_tables t ON t.id = o.table_id
       LEFT JOIN customers c ON c.id = o.customer_id
       WHERE ${whereSql}`
    )
    .get(...params) as { c: number };
  const totalCount = countRow?.c ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));

  const rows = sqlite
    .prepare(
      `SELECT
        r.id as id,
        r.receipt_number as receipt_number,
        r.billed_at as billed_at,
        r.created_at as created_at,
        r.status as status,
        r.payment_status as payment_status,
        r.total_amount as total_amount,
        (SELECT IFNULL(SUM(rr.amount_paise), 0) FROM receipt_refunds rr WHERE rr.receipt_id = r.id) as refunded_paise,
        o.id as order_id,
        o.order_type as order_type,
        o.customer_name as order_customer_name,
        o.token_number as token_number,
        t.name as table_name,
        c.name as customer_record_name,
        IFNULL(pm.name, '') as payment_mode_name
       FROM receipts r
       INNER JOIN orders o ON o.id = r.order_id
       LEFT JOIN restaurant_tables t ON t.id = o.table_id
       LEFT JOIN customers c ON c.id = o.customer_id
       LEFT JOIN payment_modes pm ON pm.id = r.payment_mode_id
       WHERE ${whereSql}
       ORDER BY r.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as {
    id: number;
    receipt_number: string;
    billed_at: string;
    created_at: string;
    status: string;
    payment_status: string;
    total_amount: number;
    refunded_paise: number;
    order_id: number;
    order_type: string;
    order_customer_name: string | null;
    token_number: number | null;
    table_name: string | null;
    customer_record_name: string | null;
    payment_mode_name: string;
  }[];

  const list = rows.map((row) => {
    const customerName = row.order_customer_name ?? row.customer_record_name ?? null;
    return {
      id: row.id,
      receipt_number: row.receipt_number,
      billed_at: row.billed_at,
      created_at: row.created_at,
      status: row.status,
      payment_status: row.payment_status,
      total_amount: row.total_amount,
      refunded_paise: row.refunded_paise,
      order_id: row.order_id,
      order_type: row.order_type,
      table_name: row.table_name,
      customer_name: customerName,
      token_number: row.token_number,
      payment_mode_name: row.payment_mode_name || null,
    };
  });

  sendSuccess(res, {
    receipts: list,
    total_count: totalCount,
    total_pages: totalPages,
    page,
    limit,
    date_range: range,
  });
});

router.get("/:id/versions", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_RECEIPTS")) {
    return;
  }
  if (!canSeeReceiptVersionHistory(req)) {
    sendError(res, 403, "FORBIDDEN", "Version history is not available for your role.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid receipt id.");
    return;
  }
  const db = getDb();
  const rec = db.select().from(receipts).where(eq(receipts.id, id)).get();
  if (!rec) {
    sendError(res, 404, "NOT_FOUND", "Receipt not found.");
    return;
  }
  const orderRow = db.select().from(orders).where(eq(orders.id, rec.orderId)).get();
  if (!orderRow) {
    sendError(res, 404, "NOT_FOUND", "Order not found.");
    return;
  }
  if (!assertReceiptAccess(req, res, orderRow.createdBy)) {
    return;
  }
  const includeSnapshots = canSeeVersionSnapshots(req);
  const vers = db.transaction((tx) => loadVersionRows(tx, id, includeSnapshots));
  sendSuccess(res, { versions: vers });
});

interface BuildPrintDataResult {
  ok: boolean;
  status?: number;
  errCode?: string;
  errMsg?: string;
  payload?: ReturnType<typeof buildPrintPayloadFromSnapshotJson>;
  receiptNumber?: string;
}

const buildPrintDataForReceipt = (
  req: Request,
  id: number,
  rawLabel: string,
  rawVersion: number | null
): BuildPrintDataResult => {
  const label =
    rawLabel === "VOID" || rawLabel === "REVISED" || rawLabel === "ORIGINAL" ? rawLabel : null;
  const printVersion = rawVersion;
  const db = getDb();
  const outlet = loadOutlet();
  if (!outlet) {
    return { ok: false, status: 500, errCode: "OUTLET_MISSING", errMsg: "Outlet configuration is missing." };
  }
  const rec = db.select().from(receipts).where(eq(receipts.id, id)).get();
  if (!rec) {
    return { ok: false, status: 404, errCode: "NOT_FOUND", errMsg: "Receipt not found." };
  }
  const orderRow = db.select().from(orders).where(eq(orders.id, rec.orderId)).get();
  if (!orderRow) {
    return { ok: false, status: 404, errCode: "NOT_FOUND", errMsg: "Order not found." };
  }
  if (printVersion != null && printVersion > rec.version) {
    return { ok: false, status: 400, errCode: "INVALID_VERSION", errMsg: "Invalid receipt version." };
  }
  if (printVersion != null && printVersion < rec.version && !canSeeVersionSnapshots(req)) {
    return {
      ok: false,
      status: 403,
      errCode: "FORBIDDEN",
      errMsg: "You cannot print superseded receipt versions.",
    };
  }
  try {
    const payload = db.transaction((tx) => {
      const tableName = loadTableName(tx, orderRow.tableId);
      const billerName = loadUserName(tx, rec.billedBy);
      const creatorName = loadUserName(tx, orderRow.createdBy);

      if (printVersion != null && printVersion < rec.version) {
        const verRow = tx
          .select()
          .from(receiptVersions)
          .where(and(eq(receiptVersions.receiptId, id), eq(receiptVersions.versionNumber, printVersion)))
          .get();
        if (!verRow) {
          throw new Error("SNAPSHOT_NOT_FOUND");
        }
        return buildPrintPayloadFromSnapshotJson(
          verRow.snapshotJson,
          outlet,
          orderRow,
          tableName,
          creatorName,
          billerName,
          label ?? "ORIGINAL"
        );
      }

      const pm =
        rec.paymentModeId != null ? tx.select().from(paymentModes).where(eq(paymentModes.id, rec.paymentModeId)).get() : null;
      const lines = loadReceiptPrintLines(tx, rec.orderId);
      const allCharges = tx.select().from(additionalCharges).where(eq(additionalCharges.isActive, 1)).all();
      const chargeById = new Map(allCharges.map((c) => [c.id, c]));
      const linesCalc: BillingLineInput[] = [];
      let loyaltyGstPaise = 0;
      const taxMode = outlet.taxMode === "INCLUSIVE" ? "INCLUSIVE" : "EXCLUSIVE";
      for (const it of tx.select().from(orderItems).where(eq(orderItems.orderId, rec.orderId)).orderBy(asc(orderItems.id)).all()) {
        if (it.isCancelled) {
          continue;
        }
        const mods = tx.select().from(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, it.id)).all();
        const lineTotal = lineTotalFromParts(
          it.priceSnapshot,
          it.quantity,
          mods.map((m) => ({ price_snapshot: m.priceSnapshot, quantity: m.quantity }))
        );
        linesCalc.push({ lineTotalPaise: lineTotal, isTaxable: it.isTaxableSnapshot === 1 });
        if (it.isLoyaltyReward === 1 && it.isTaxableSnapshot === 1) {
          const giftPrice = (it.loyaltyGstBasePrice || 0) * it.quantity;
          if (giftPrice > 0) {
            loyaltyGstPaise +=
              taxMode === "INCLUSIVE"
                ? giftPrice - Math.round((giftPrice * 10000) / (10000 + outlet.gstRate))
                : Math.round((giftPrice * outlet.gstRate) / 10000);
          }
        }
      }
      let discountInput: PredefinedDiscountCalcInput = { kind: "none" };
      if (rec.couponCode) {
        discountInput = { kind: "coupon", discountAmountPaise: rec.discountAmount };
      } else if (rec.discountType === "PERCENTAGE" || rec.discountType === "FLAT") {
        if (rec.discountValue != null) {
          discountInput = {
            kind: "predefined",
            discountType: rec.discountType as "PERCENTAGE" | "FLAT",
            value: rec.discountValue,
            maxDiscountCapPaise: null,
          };
        }
      }
      const chargeInputs: AdditionalChargeCalcInput[] = allCharges
        .filter((c) => appliesChargeToOrder(c.applyTo, orderRow.orderType))
        .map((c) => ({
          id: c.id,
          chargeType: c.chargeType as "PERCENTAGE" | "FLAT",
          value: c.value,
          included: true,
        }));
      const calc = computeBilling({
        lines: linesCalc,
        taxCalcModeSnapshot: orderRow.taxCalcModeSnapshot,
        gstRate: outlet.gstRate,
        discount: discountInput,
        additionalCharges: chargeInputs,
        extraTaxAmountPaise: loyaltyGstPaise,
      });
      const chargeBreakdownNamed = calc.chargeBreakdown.map((cb) => ({
        id: cb.id,
        name: chargeById.get(cb.id)?.name ?? "Charge",
        amount_paise: cb.amountPaise,
      }));
      let discountLabel: string | null = rec.couponCode ?? null;
      if (!discountLabel && (rec.discountType === "PERCENTAGE" || rec.discountType === "FLAT")) {
        const did = resolvePredefinedDiscountId(tx, rec, orderRow.orderType);
        if (did != null) {
          const d = tx.select().from(discounts).where(eq(discounts.id, did)).get();
          discountLabel = d?.name ?? null;
        }
      }
      const autoVoid = rec.status === "VOID" ? "VOID" : null;
      const stateLabel = label ?? autoVoid;
      return {
        receipt_number: rec.receiptNumber,
        invoice_state_label: stateLabel,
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
          subtotal_paise: rec.subtotal,
          discount_amount_paise: rec.discountAmount,
          tax_amount_paise: rec.taxAmount,
          loyalty_gst_amount_paise: loyaltyGstPaise,
          gst_percent_display: calc.displayGstPercent,
          additional_charges_amount_paise: rec.additionalChargesAmount,
          charge_breakdown: chargeBreakdownNamed,
          round_off_paise: rec.roundOffAmount,
          final_total_paise: rec.totalAmount,
        },
        discount_label: discountLabel,
        payment_mode_name: pm?.name ?? "—",
        payment_status: rec.paymentStatus,
        served_by_name: creatorName,
        billed_by_name: billerName,
        loyalty: {
          points_earned: rec.loyaltyPointsEarned,
          points_deducted: rec.loyaltyPointsDeducted,
          new_balance: null,
        },
      };
    });
    return { ok: true, payload, receiptNumber: rec.receiptNumber };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "SNAPSHOT_NOT_FOUND") {
      return { ok: false, status: 404, errCode: "NOT_FOUND", errMsg: "Version snapshot not found." };
    }
    console.error("[receipts/print-data builder]", e);
    return { ok: false, status: 500, errCode: "SERVER_ERROR", errMsg: "Could not build print data." };
  }
};

router.get("/:id/print-data", (req, res) => {
  if (!checkPermission(req, res, "CAN_PRINT_INVOICE")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid receipt id.");
    return;
  }
  const labelRaw = typeof req.query.label === "string" ? req.query.label.trim().toUpperCase() : "";
  const versionQ = req.query.version != null ? Number.parseInt(String(req.query.version), 10) : NaN;
  const printVersion = Number.isInteger(versionQ) ? versionQ : null;

  const result = buildPrintDataForReceipt(req, id, labelRaw, printVersion);
  if (!result.ok) {
    sendError(res, result.status ?? 500, result.errCode ?? "SERVER_ERROR", result.errMsg ?? "Could not build print data.");
    return;
  }
  sendSuccess(res, { print: result.payload });
});

router.get("/:id/pdf-data", (req, res) => {
  if (!checkPermission(req, res, "CAN_PRINT_INVOICE")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid receipt id.");
    return;
  }
  const labelRaw = typeof req.query.label === "string" ? req.query.label.trim().toUpperCase() : "";
  const versionQ = req.query.version != null ? Number.parseInt(String(req.query.version), 10) : NaN;
  const printVersion = Number.isInteger(versionQ) ? versionQ : null;

  const result = buildPrintDataForReceipt(req, id, labelRaw, printVersion);
  if (!result.ok) {
    sendError(res, result.status ?? 500, result.errCode ?? "SERVER_ERROR", result.errMsg ?? "Could not build PDF data.");
    return;
  }

  insertAuditLog({
    userId: getUserId(req),
    branchId: req.branch?.id ?? null,
    action: "RECEIPT_DOWNLOADED_PDF",
    entityType: "receipt",
    entityId: id,
    oldValue: null,
    newValue: { receipt_number: result.receiptNumber ?? null },
  });

  sendSuccess(res, { print: result.payload });
});

router.get("/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_RECEIPTS")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid receipt id.");
    return;
  }
  const db = getDb();
  const rec = db.select().from(receipts).where(eq(receipts.id, id)).get();
  if (!rec) {
    sendError(res, 404, "NOT_FOUND", "Receipt not found.");
    return;
  }
  const orderRow = db.select().from(orders).where(eq(orders.id, rec.orderId)).get();
  if (!orderRow) {
    sendError(res, 404, "NOT_FOUND", "Order not found.");
    return;
  }
  if (!assertReceiptAccess(req, res, orderRow.createdBy)) {
    return;
  }

  const detail = db.transaction((tx) => {
    const tableName = loadTableName(tx, orderRow.tableId);
    const customerName = loadCustomerName(tx, orderRow);
    const createdByName = loadUserName(tx, orderRow.createdBy);
    const billedByName = loadUserName(tx, rec.billedBy);
    const reopenedByName = loadUserName(tx, rec.reopenedBy);
    const voidedByName = loadUserName(tx, rec.voidedBy);
    const pm =
      rec.paymentModeId != null ? tx.select().from(paymentModes).where(eq(paymentModes.id, rec.paymentModeId)).get() : null;
    const discountId = resolvePredefinedDiscountId(tx, rec, orderRow.orderType);
    const ois = tx.select().from(orderItems).where(eq(orderItems.orderId, rec.orderId)).orderBy(asc(orderItems.id)).all();
    const items = ois.map((it) => {
      const mods = tx.select().from(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, it.id)).all();
      const lineTotal = lineTotalFromParts(
        it.priceSnapshot,
        it.quantity,
        mods.map((m) => ({ price_snapshot: m.priceSnapshot, quantity: m.quantity }))
      );
      const unitBase = it.priceSnapshot + mods.reduce((s, m) => s + m.priceSnapshot * m.quantity, 0);
      return {
        id: it.id,
        item_name_snapshot: it.itemNameSnapshot,
        variant_name_snapshot: it.variantNameSnapshot,
        price_snapshot: it.priceSnapshot,
        is_taxable_snapshot: it.isTaxableSnapshot === 1,
        quantity: it.quantity,
        is_cancelled: it.isCancelled === 1,
        line_total_paise: lineTotal,
        unit_price_paise: unitBase,
        modifiers: mods.map((m) => ({
          modifier_name_snapshot: m.modifierNameSnapshot,
          price_snapshot: m.priceSnapshot,
          quantity: m.quantity,
        })),
      };
    });
    const kotBatches = loadKotBatchGroups(tx, rec.orderId);
    const showVersions = canSeeReceiptVersionHistory(req);
    const versions = showVersions ? loadVersionRows(tx, id, canSeeVersionSnapshots(req)) : [];
    const refundRows = tx.select().from(receiptRefunds).where(eq(receiptRefunds.receiptId, id)).orderBy(asc(receiptRefunds.id)).all();
    const totalRefundedPaise = refundRows.reduce((s, r) => s + r.amountPaise, 0);
    const refunds = refundRows.map((r) => ({
      id: r.id,
      amount_paise: r.amountPaise,
      reason: r.reason,
      created_by: r.createdBy,
      created_by_name: loadUserName(tx, r.createdBy),
      created_at: r.createdAt,
    }));
    const allNotes = tx.select().from(receiptNotes).where(eq(receiptNotes.receiptId, id)).orderBy(asc(receiptNotes.id)).all();
    const seeInternal = canSeeInternalReceiptNotes(req);
    const notes = (seeInternal ? allNotes : allNotes.filter((n) => n.isInternal !== 1)).map((n) => ({
      id: n.id,
      body: n.body,
      is_internal: n.isInternal === 1,
      created_by: n.createdBy,
      created_by_name: loadUserName(tx, n.createdBy),
      created_at: n.createdAt,
    }));
    return {
      receipt: snakeReceipt(rec),
      order: {
        id: orderRow.id,
        order_type: orderRow.orderType,
        status: orderRow.status,
        table_id: orderRow.tableId,
        table_name: tableName,
        customer_name: customerName,
        delivery_person: orderRow.deliveryPerson,
        token_number: orderRow.tokenNumber,
        created_by: orderRow.createdBy,
        created_by_name: createdByName,
        tax_calc_mode_snapshot: orderRow.taxCalcModeSnapshot,
      },
      payment_mode_name: pm?.name ?? null,
      discount_id: discountId,
      line_items: items,
      kot_batches: kotBatches,
      audit: {
        billed_by_name: billedByName,
        reopened_by_name: reopenedByName,
        voided_by_name: voidedByName,
      },
      versions,
      version_history_visible: showVersions,
      refunds,
      notes,
      refund_summary: {
        total_refunded_paise: totalRefundedPaise,
        receipt_total_paise: rec.totalAmount,
        remaining_paise: rec.totalAmount - totalRefundedPaise,
        fully_refunded: totalRefundedPaise >= rec.totalAmount,
      },
    };
  });

  sendSuccess(res, detail);
});

router.post("/:id/refund", (req, res) => {
  if (!checkPermission(req, res, "CAN_REFUND_RECEIPT")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid receipt id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const amountRaw = body.amount_paise ?? body.amountPaise;
  const amountPaise = typeof amountRaw === "number" ? amountRaw : Number(amountRaw);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    sendError(res, 400, "VALIDATION_ERROR", "amount_paise must be a positive integer.");
    return;
  }
  if (!reason) {
    sendError(res, 400, "VALIDATION_ERROR", "Refund reason is required.");
    return;
  }

  const db = getDb();
  const outlet = loadOutlet();
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet configuration is missing.");
    return;
  }
  const recPre = db.select().from(receipts).where(eq(receipts.id, id)).get();
  const orderPre = recPre ? db.select().from(orders).where(eq(orders.id, recPre.orderId)).get() : null;
  if (!recPre || !orderPre) {
    sendError(res, 404, "NOT_FOUND", "Receipt not found.");
    return;
  }
  if (!assertReceiptAccess(req, res, orderPre.createdBy)) {
    return;
  }

  try {
    const result = db.transaction((tx) => {
      const rec = tx.select().from(receipts).where(eq(receipts.id, id)).get();
      if (!rec) {
        throw new Error("NOT_FOUND");
      }
      if (rec.status === "VOID") {
        throw new Error("VOID");
      }
      if (rec.status !== "LOCKED") {
        throw new Error("BAD_STATE");
      }
      const orderRow = tx.select().from(orders).where(eq(orders.id, rec.orderId)).get();
      if (!orderRow) {
        throw new Error("NOT_FOUND");
      }

      const existingRefunds = tx.select().from(receiptRefunds).where(eq(receiptRefunds.receiptId, id)).all();
      const prevRefunded = existingRefunds.reduce((s, r) => s + r.amountPaise, 0);
      if (prevRefunded + amountPaise > rec.totalAmount) {
        throw new Error("REFUND_EXCEEDS_TOTAL");
      }

      const ins = tx
        .insert(receiptRefunds)
        .values({
          receiptId: id,
          amountPaise,
          reason,
          createdBy: userId,
          createdAt: nowIso(),
          branchId: rec.branchId,
        })
        .returning()
        .get();
      if (!ins) {
        throw new Error("INSERT_FAILED");
      }

      const customerId = rec.customerId ?? orderRow.customerId;
      if (customerId != null) {
        const cust = tx.select().from(customers).where(eq(customers.id, customerId)).get();
        if (cust) {
          const nextSpend = Math.max(0, cust.totalSpend - amountPaise);
          tx
            .update(customers)
            .set({
              totalSpend: nextSpend,
              updatedAt: nowIso(),
            })
            .where(eq(customers.id, customerId))
            .run();
        }
      }

      insertAuditLog({
        userId,
        action: "RECEIPT_REFUNDED",
        entityType: "receipt",
        entityId: id,
        oldValue: { refunded_before_paise: prevRefunded },
        newValue: {
          amount_paise: amountPaise,
          reason,
          total_refunded_paise: prevRefunded + amountPaise,
        },
      });

      return { ins, rec, orderRow, totalRefundedPaise: prevRefunded + amountPaise };
    });

    emitReceiptRefunded({
      receipt_id: id,
      order_id: result.rec.orderId,
      table_id: result.orderRow.tableId,
      amount_paise: result.ins.amountPaise,
      total_refunded_paise: result.totalRefundedPaise,
    });

    sendSuccess(res, {
      refund: {
        id: result.ins.id,
        receipt_id: result.ins.receiptId,
        amount_paise: result.ins.amountPaise,
        reason: result.ins.reason,
        created_by: result.ins.createdBy,
        created_at: result.ins.createdAt,
      },
      refund_summary: {
        total_refunded_paise: result.totalRefundedPaise,
        receipt_total_paise: result.rec.totalAmount,
        remaining_paise: result.rec.totalAmount - result.totalRefundedPaise,
        fully_refunded: result.totalRefundedPaise >= result.rec.totalAmount,
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "NOT_FOUND") {
      sendError(res, 404, "NOT_FOUND", "Receipt not found.");
      return;
    }
    if (msg === "VOID") {
      sendError(res, 400, "INVALID_STATE", "Cannot refund a void receipt.");
      return;
    }
    if (msg === "BAD_STATE") {
      sendError(res, 400, "INVALID_STATE", "Receipt must be locked to refund.");
      return;
    }
    if (msg === "REFUND_EXCEEDS_TOTAL") {
      sendError(res, 400, "REFUND_EXCEEDS_TOTAL", "Refund amount would exceed receipt total.");
      return;
    }
    console.error("[receipts/refund]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not record refund.");
  }
});

router.post("/:id/notes", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_RECEIPTS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid receipt id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const noteBody = typeof body.body === "string" ? body.body.trim() : "";
  if (!noteBody) {
    sendError(res, 400, "VALIDATION_ERROR", "Note body is required.");
    return;
  }
  const perms = req.auth?.permissions ?? [];
  const canInternal = perms.includes("CAN_PRINT_INVOICE") || perms.includes("CAN_MANAGE_ROLES");
  const isInternal = canInternal && body.is_internal === true ? 1 : 0;

  const db = getDb();
  const recPre = db.select().from(receipts).where(eq(receipts.id, id)).get();
  const orderPre = recPre ? db.select().from(orders).where(eq(orders.id, recPre.orderId)).get() : null;
  if (!recPre || !orderPre) {
    sendError(res, 404, "NOT_FOUND", "Receipt not found.");
    return;
  }
  if (!assertReceiptAccess(req, res, orderPre.createdBy)) {
    return;
  }

  try {
    const row = db.transaction((tx) => {
      const rec = tx.select().from(receipts).where(eq(receipts.id, id)).get();
      if (!rec) {
        throw new Error("NOT_FOUND");
      }
      return tx
        .insert(receiptNotes)
        .values({
          receiptId: id,
          body: noteBody,
          isInternal,
          createdBy: userId,
          createdAt: nowIso(),
        })
        .returning()
        .get();
    });
    if (!row) {
      sendError(res, 500, "SERVER_ERROR", "Could not save note.");
      return;
    }

    insertAuditLog({
      userId,
      action: "RECEIPT_NOTE_ADDED",
      entityType: "receipt",
      entityId: id,
      oldValue: null,
      newValue: { note_id: row.id, is_internal: isInternal === 1 },
    });

    sendSuccess(res, {
      note: {
        id: row.id,
        receipt_id: row.receiptId,
        body: row.body,
        is_internal: row.isInternal === 1,
        created_by: row.createdBy,
        created_at: row.createdAt,
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "NOT_FOUND") {
      sendError(res, 404, "NOT_FOUND", "Receipt not found.");
      return;
    }
    console.error("[receipts/notes]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not save note.");
  }
});


router.post("/:id/void", (req, res) => {
  if (!checkPermission(req, res, "CAN_VOID_RECEIPT")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid receipt id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const voidReason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!voidReason) {
    sendError(res, 400, "VALIDATION_ERROR", "Void reason is required.");
    return;
  }

  const db = getDb();
  const recPre = db.select().from(receipts).where(eq(receipts.id, id)).get();
  const orderPre = recPre ? db.select().from(orders).where(eq(orders.id, recPre.orderId)).get() : null;
  if (!recPre || !orderPre) {
    sendError(res, 404, "NOT_FOUND", "Receipt not found.");
    return;
  }
  if (!assertReceiptAccess(req, res, orderPre.createdBy)) {
    return;
  }

  try {
    // v1 limitation: voiding a receipt does not reverse linked customer stats (visit_count, total_spend,
    // last_visit). Reversals would require idempotent adjustment logic and are deferred.
    const updated = db.transaction((tx) => {
      const rec = tx.select().from(receipts).where(eq(receipts.id, id)).get();
      if (!rec) {
        throw new Error("NOT_FOUND");
      }
      if (rec.status === "VOID") {
        throw new Error("ALREADY_VOID");
      }
      if (rec.status !== "LOCKED") {
        throw new Error("BAD_STATE");
      }
      const orderRow = tx.select().from(orders).where(eq(orders.id, rec.orderId)).get();
      if (!orderRow) {
        throw new Error("NOT_FOUND");
      }

      tx
        .update(receipts)
        .set({
          status: "VOID",
          voidedBy: userId,
          voidedAt: nowIso(),
          voidReason,
        })
        .where(eq(receipts.id, id))
        .run();

      const after = tx.select().from(receipts).where(eq(receipts.id, id)).get();
      if (!after) {
        throw new Error("NOT_FOUND");
      }

      insertAuditLog({
        userId,
        action: "RECEIPT_VOIDED",
        entityType: "receipt",
        entityId: id,
        oldValue: { status: rec.status },
        newValue: { status: "VOID", void_reason: voidReason },
      });

      return { after, orderRow };
    });

    emitReceiptVoided({
      receipt_id: id,
      order_id: updated.after.orderId,
      table_id: updated.orderRow.tableId,
    });

    recordSyncEventFromRequest(req, "RECEIPT_VOIDED", {
      receipt_id: id,
      order_id: updated.after.orderId,
      table_id: updated.orderRow.tableId,
    });

    invalidateAnalyticsCache();

    // Sprint 24 Phase 5 — fire-and-forget loyalty reversal, exactly like the stock-deduction
    // sweep. A failure here logs but cannot un-void the receipt. The helper itself is
    // transactional + idempotent (guards against double-runs via a VOID_REVERSAL marker).
    setImmediate(() => {
      const outcome = runLoyaltyReversalForVoidedReceipt(id);
      if (outcome.ran) {
        try {
          insertAuditLog({
            userId,
            action: "LOYALTY_VOID_REVERSED",
            entityType: "receipt",
            entityId: id,
            oldValue: null,
            newValue: {
              points_reversed: outcome.pointsReversed,
              points_restored_from_redemption: outcome.pointsRestoredFromRedemption,
              went_negative: outcome.wentNegative,
            },
          });
        } catch (e) {
          console.error("[receipts/void loyalty-audit]", e);
        }
      }
    });

    sendSuccess(res, { receipt: snakeReceipt(updated.after) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "NOT_FOUND") {
      sendError(res, 404, "NOT_FOUND", "Receipt not found.");
      return;
    }
    if (msg === "ALREADY_VOID") {
      sendError(res, 400, "INVALID_STATE", "Receipt is already void.");
      return;
    }
    if (msg === "BAD_STATE") {
      sendError(res, 400, "INVALID_STATE", "Receipt cannot be voided.");
      return;
    }
    console.error("[receipts/void]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not void receipt.");
  }
});

export const receiptsRouter = router;
