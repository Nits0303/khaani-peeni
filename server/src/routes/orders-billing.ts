import type { Request, Router } from "express";
import { and, asc, desc, eq, like, sql } from "drizzle-orm";
import {
  computeBilling,
  lineTotalFromParts,
  type AdditionalChargeCalcInput,
  type BillingLineInput,
  type PredefinedDiscountCalcInput,
} from "../../../shared/src/billing-calc";
import { getDb } from "../db";
import {
  additionalCharges,
  auditLogs,
  coupons,
  customers,
  discounts,
  orderItemModifiers,
  orderItems,
  orders,
  outletConfig,
  paymentModes,
  receipts,
  restaurantTables,
  users,
} from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkCouponDatesInOutlet } from "../lib/coupon-dates";
import { outletLocalDateString } from "../lib/outlet-time";
import { emitReceiptGenerated } from "../lib/order-events";
import {
  isValidOrderPhone,
  normalizeOrderPhone,
  resolveOrCreateCustomerForOrder,
} from "../lib/customer-order-link";
import { invalidateAnalyticsCache } from "../lib/analytics-cache";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { runStockDeductionForOrder } from "../lib/stock-deduction-from-order";

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const appliesChargeToOrder = (applyTo: string, orderType: string): boolean => {
  if (applyTo === "ALL") {
    return true;
  }
  return applyTo === orderType;
};

const nowIso = (): string => new Date().toISOString();

const outletTimezoneOrUtc = (outlet: typeof outletConfig.$inferSelect | undefined): string =>
  outlet?.timezone && String(outlet.timezone).trim() ? String(outlet.timezone) : "UTC";

const calcCouponDiscountPaise = (row: typeof coupons.$inferSelect, orderAmountPaise: number): number => {
  if (row.discountType === "PERCENTAGE") {
    let amt = Math.round((orderAmountPaise * row.value) / 10000);
    if (row.maxDiscountCap != null && row.maxDiscountCap > 0) {
      amt = Math.min(amt, row.maxDiscountCap);
    }
    return Math.min(amt, orderAmountPaise);
  }
  return Math.min(row.value, orderAmountPaise);
};

const validateCouponRow = (
  row: typeof coupons.$inferSelect,
  orderAmountPaise: number,
  timeZone: string
): { ok: true; discountPaise: number } | { ok: false; message: string } => {
  if (row.isActive !== 1) {
    return { ok: false, message: "Coupon inactive." };
  }
  const dates = checkCouponDatesInOutlet(row.validFrom, row.validUntil, timeZone);
  if (!dates.ok) {
    return {
      ok: false,
      message: dates.reason === "EXPIRED" ? "Coupon expired." : "Coupon not yet active.",
    };
  }
  if (row.maxUses != null && row.maxUses > 0 && row.timesUsed >= row.maxUses) {
    return { ok: false, message: "Coupon usage limit reached." };
  }
  if (orderAmountPaise < row.minOrderAmount) {
    return { ok: false, message: "Below minimum order for coupon." };
  }
  return { ok: true, discountPaise: calcCouponDiscountPaise(row, orderAmountPaise) };
};

export const registerOrdersBillingRoutes = (router: Router): void => {
  router.post("/:id/bill", (req, res) => {
    if (!checkPermission(req, res, "CAN_MARK_ORDER_COMPLETED")) {
      return;
    }
    const userId = getUserId(req);
    if (userId === null) {
      sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
      return;
    }

    const orderId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId)) {
      sendError(res, 400, "INVALID_ID", "Invalid order id.");
      return;
    }

    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const paymentStatusRaw = typeof body.payment_status === "string" ? body.payment_status.trim().toUpperCase() : "";
    if (paymentStatusRaw !== "PAID" && paymentStatusRaw !== "NOT_PAID") {
      sendError(res, 400, "VALIDATION_ERROR", "payment_status must be PAID or NOT_PAID.");
      return;
    }
    const paymentModeId = Number(body.payment_mode_id);
    if (!Number.isInteger(paymentModeId)) {
      sendError(res, 400, "VALIDATION_ERROR", "payment_mode_id is required.");
      return;
    }
    const discountIdRaw = body.discount_id;
    const discountId =
      discountIdRaw === null || discountIdRaw === undefined || discountIdRaw === ""
        ? null
        : Number(discountIdRaw);
    if (discountId !== null && !Number.isInteger(discountId)) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid discount_id.");
      return;
    }
    const couponCodeRaw = typeof body.coupon_code === "string" ? body.coupon_code.trim() : "";
    const couponCode = couponCodeRaw ? couponCodeRaw.toUpperCase() : "";

    const appliedChargesRaw = body.applied_charges;
    if (!Array.isArray(appliedChargesRaw) || appliedChargesRaw.some((x) => !Number.isInteger(Number(x)))) {
      sendError(res, 400, "VALIDATION_ERROR", "applied_charges must be an array of integers.");
      return;
    }
    const appliedChargeIds = [...new Set(appliedChargesRaw.map((x) => Number(x)))] as number[];

    if (discountId !== null && couponCode) {
      sendError(res, 400, "VALIDATION_ERROR", "Apply either a discount or a coupon, not both.");
      return;
    }

    const db = getDb();
    const outlet = db.select().from(outletConfig).limit(1).get();
    if (!outlet) {
      sendError(res, 500, "OUTLET_MISSING", "Outlet configuration is missing.");
      return;
    }

    try {
      const result = db.transaction((tx) => {
        const orderRow = tx.select().from(orders).where(eq(orders.id, orderId)).get();
        if (!orderRow) {
          throw new Error("NOT_FOUND");
        }
        if (orderRow.status !== "COMPLETED") {
          throw new Error("NOT_COMPLETED");
        }
        const existingReceipt = tx.select().from(receipts).where(eq(receipts.orderId, orderId)).get();
        if (existingReceipt) {
          throw new Error("ALREADY_BILLED");
        }

        let receiptCustomerId = orderRow.customerId;
        if (receiptCustomerId == null) {
          const nm = orderRow.customerName?.trim();
          const phRaw = orderRow.customerPhone?.trim();
          if (nm && phRaw) {
            const np = normalizeOrderPhone(phRaw);
            if (isValidOrderPhone(np)) {
              try {
                receiptCustomerId = resolveOrCreateCustomerForOrder(tx, nm, np);
                tx
                  .update(orders)
                  .set({ customerId: receiptCustomerId, customerPhone: np, updatedAt: nowIso() })
                  .where(eq(orders.id, orderId))
                  .run();
              } catch (e) {
                console.error("[orders/bill resolve customer]", e);
                throw new Error("CUSTOMER_RESOLVE_FAILED");
              }
            }
          }
        }

        const ois = tx
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, orderId))
          .orderBy(asc(orderItems.id))
          .all();

        const lines: BillingLineInput[] = [];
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
          lines.push({
            lineTotalPaise: lineTotal,
            isTaxable: it.isTaxableSnapshot === 1,
          });
        }

        const subtotalCheck = lines.reduce((s, l) => s + l.lineTotalPaise, 0);
        if (subtotalCheck <= 0) {
          throw new Error("EMPTY_ORDER");
        }

        let discountInput: PredefinedDiscountCalcInput = { kind: "none" };
        let receiptDiscountType: string | null = null;
        let receiptDiscountValue: number | null = null;
        let receiptCouponCode: string | null = null;
        let discountDisplayName: string | null = null;

        if (discountId !== null) {
          const dRow = tx.select().from(discounts).where(eq(discounts.id, discountId)).get();
          if (!dRow || dRow.isActive !== 1) {
            throw new Error("BAD_DISCOUNT");
          }
          if (dRow.appliesTo !== "ALL" && dRow.appliesTo !== orderRow.orderType) {
            throw new Error("BAD_DISCOUNT");
          }
          if (subtotalCheck < dRow.minOrderAmount) {
            throw new Error("DISCOUNT_MIN");
          }
          if (dRow.discountType !== "PERCENTAGE" && dRow.discountType !== "FLAT") {
            throw new Error("BAD_DISCOUNT");
          }
          discountInput = {
            kind: "predefined",
            discountType: dRow.discountType,
            value: dRow.value,
            maxDiscountCapPaise: dRow.maxDiscountCap,
          };
          receiptDiscountType = dRow.discountType;
          receiptDiscountValue = dRow.value;
          discountDisplayName = dRow.name;
        } else if (couponCode) {
          const cRow = tx.select().from(coupons).where(sql`upper(${coupons.code}) = ${couponCode}`).get();
          if (!cRow) {
            throw new Error("BAD_COUPON");
          }
          const v = validateCouponRow(cRow, subtotalCheck, outletTimezoneOrUtc(outlet));
          if (!v.ok) {
            throw new Error("BAD_COUPON");
          }
          discountInput = { kind: "coupon", discountAmountPaise: v.discountPaise };
          receiptDiscountType = "COUPON";
          receiptDiscountValue = v.discountPaise;
          receiptCouponCode = cRow.code;
          discountDisplayName = cRow.code;
        }

        const allCharges = tx.select().from(additionalCharges).where(eq(additionalCharges.isActive, 1)).all();
        const chargeById = new Map(allCharges.map((c) => [c.id, c]));
        const chargeInputs: AdditionalChargeCalcInput[] = allCharges
          .filter((c) => appliesChargeToOrder(c.applyTo, orderRow.orderType))
          .map((c) => ({
            id: c.id,
            chargeType: c.chargeType as "PERCENTAGE" | "FLAT",
            value: c.value,
            included: appliedChargeIds.includes(c.id),
          }));

        for (const id of appliedChargeIds) {
          const ch = chargeById.get(id);
          if (!ch || ch.isActive !== 1) {
            throw new Error("BAD_CHARGE");
          }
          if (!appliesChargeToOrder(ch.applyTo, orderRow.orderType)) {
            throw new Error("BAD_CHARGE");
          }
        }

        const pm = tx.select().from(paymentModes).where(eq(paymentModes.id, paymentModeId)).get();
        if (!pm || pm.isActive !== 1) {
          throw new Error("BAD_PAYMENT_MODE");
        }

        const calc = computeBilling({
          lines,
          taxCalcModeSnapshot: orderRow.taxCalcModeSnapshot,
          gstRate: outlet.gstRate,
          discount: discountInput,
          additionalCharges: chargeInputs,
        });

        const serviceDate = outletLocalDateString(outlet.timezone);
        const prefix = `${serviceDate}-`;
        const likePattern = `${prefix}%`;
        const last = tx
          .select({ receiptNumber: receipts.receiptNumber })
          .from(receipts)
          .where(like(receipts.receiptNumber, likePattern))
          .orderBy(desc(receipts.receiptNumber))
          .limit(1)
          .get();
        let nextSeq = 1;
        if (last?.receiptNumber) {
          const parts = last.receiptNumber.split("-");
          const lastPart = parts[parts.length - 1];
          const n = Number.parseInt(lastPart ?? "", 10);
          if (Number.isInteger(n)) {
            nextSeq = n + 1;
          }
        }
        const receiptNumber = `${prefix}${String(nextSeq).padStart(5, "0")}`;

        const ins = tx
          .insert(receipts)
          .values({
            receiptNumber,
            orderId,
            customerId: receiptCustomerId,
            version: 1,
            status: "LOCKED",
            paymentStatus: paymentStatusRaw,
            paymentModeId,
            subtotal: calc.subtotalPaise,
            taxAmount: calc.taxAmountPaise,
            discountAmount: calc.discountAmountPaise,
            discountType: receiptDiscountType,
            discountValue: receiptDiscountValue,
            couponCode: receiptCouponCode,
            additionalChargesAmount: calc.additionalChargesAmountPaise,
            roundOffAmount: calc.roundOffPaise,
            totalAmount: calc.finalTotalPaise,
            billedBy: userId,
            billedAt: nowIso(),
            branchId: orderRow.branchId,
          })
          .returning()
          .get();
        if (!ins) {
          throw new Error("INSERT_FAILED");
        }

        tx.update(orders).set({ status: "BILLED", updatedAt: nowIso() }).where(eq(orders.id, orderId)).run();

        if (couponCode && receiptCouponCode) {
          const cRow = tx.select().from(coupons).where(sql`upper(${coupons.code}) = ${couponCode}`).get();
          if (cRow) {
            tx
              .update(coupons)
              .set({ timesUsed: sql`${coupons.timesUsed} + 1` })
              .where(eq(coupons.id, cRow.id))
              .run();
          }
        }

        if (receiptCustomerId != null) {
          const cust = tx.select().from(customers).where(eq(customers.id, receiptCustomerId)).get();
          if (cust) {
            tx
              .update(customers)
              .set({
                visitCount: cust.visitCount + 1,
                totalSpend: cust.totalSpend + calc.finalTotalPaise,
                lastVisit: nowIso(),
                updatedAt: nowIso(),
              })
              .where(eq(customers.id, receiptCustomerId))
              .run();
          }
        }

        tx.insert(auditLogs)
          .values({
            userId,
            action: "RECEIPT_GENERATED",
            entityType: "receipt",
            entityId: ins.id,
            oldValue: null,
            newValue: JSON.stringify({ total_amount: calc.finalTotalPaise, order_id: orderId }),
          })
          .run();

        const table =
          orderRow.tableId != null
            ? tx.select().from(restaurantTables).where(eq(restaurantTables.id, orderRow.tableId)).get()
            : null;
        const biller = tx.select({ name: users.name }).from(users).where(eq(users.id, userId)).get();
        const creator = tx.select({ name: users.name }).from(users).where(eq(users.id, orderRow.createdBy)).get();

        const chargeBreakdownNamed = calc.chargeBreakdown.map((cb) => ({
          id: cb.id,
          name: chargeById.get(cb.id)?.name ?? "Charge",
          amount_paise: cb.amountPaise,
        }));

        return {
          receipt: ins,
          calc,
          orderRow,
          table,
          paymentModeName: pm.name,
          billerName: biller?.name ?? null,
          creatorName: creator?.name ?? null,
          ois,
          discountDisplayName,
          chargeBreakdownNamed,
        };
      });

      emitReceiptGenerated({
        receipt_id: result.receipt.id,
        order_id: orderId,
        table_id: result.orderRow.tableId,
        total_amount: result.receipt.totalAmount,
      });

      recordSyncEventFromRequest(req, "RECEIPT_GENERATED", {
        receipt_id: result.receipt.id,
        order_id: orderId,
        table_id: result.orderRow.tableId,
        total_amount: result.receipt.totalAmount,
        payment_status: result.receipt.paymentStatus,
      });

      invalidateAnalyticsCache();

      setImmediate(() => {
        runStockDeductionForOrder(orderId, result.receipt.id, userId);
      });

      const printLines: {
        item_name: string;
        variant_name: string;
        qty: number;
        unit_price_paise: number;
        line_total_paise: number;
        is_taxable: boolean;
        modifiers: { name: string; qty: number; price_each_paise: number }[];
      }[] = [];

      const db2 = getDb();
      for (const it of result.ois) {
        if (it.isCancelled) {
          continue;
        }
        const mods = db2.select().from(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, it.id)).all();
        const lineTotal = lineTotalFromParts(
          it.priceSnapshot,
          it.quantity,
          mods.map((m) => ({ price_snapshot: m.priceSnapshot, quantity: m.quantity }))
        );
        const unitBase = it.priceSnapshot + mods.reduce((s, m) => s + m.priceSnapshot * m.quantity, 0);
        printLines.push({
          item_name: it.itemNameSnapshot,
          variant_name: it.variantNameSnapshot,
          qty: it.quantity,
          unit_price_paise: unitBase,
          line_total_paise: lineTotal,
          is_taxable: it.isTaxableSnapshot === 1,
          modifiers: mods.map((m) => ({
            name: m.modifierNameSnapshot,
            qty: m.quantity,
            price_each_paise: m.priceSnapshot,
          })),
        });
      }

      sendSuccess(res, {
        receipt: {
          id: result.receipt.id,
          receipt_number: result.receipt.receiptNumber,
          order_id: result.receipt.orderId,
          total_amount: result.receipt.totalAmount,
          payment_status: result.receipt.paymentStatus,
          payment_mode_id: result.receipt.paymentModeId,
          subtotal: result.receipt.subtotal,
          tax_amount: result.receipt.taxAmount,
          discount_amount: result.receipt.discountAmount,
          round_off_amount: result.receipt.roundOffAmount,
          additional_charges_amount: result.receipt.additionalChargesAmount,
          billed_at: result.receipt.billedAt,
        },
        print: {
          receipt_number: result.receipt.receiptNumber,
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
            id: orderId,
            order_type: result.orderRow.orderType,
            table_name: result.table?.name ?? null,
            customer_name: result.orderRow.customerName,
            token_number: result.orderRow.tokenNumber,
          },
          lines: printLines,
          calc: {
            subtotal_paise: result.calc.subtotalPaise,
            discount_amount_paise: result.calc.discountAmountPaise,
            tax_amount_paise: result.calc.taxAmountPaise,
            gst_percent_display: result.calc.displayGstPercent,
            additional_charges_amount_paise: result.calc.additionalChargesAmountPaise,
            charge_breakdown: result.chargeBreakdownNamed,
            round_off_paise: result.calc.roundOffPaise,
            final_total_paise: result.calc.finalTotalPaise,
          },
          discount_label: result.discountDisplayName,
          payment_mode_name: result.paymentModeName,
          payment_status: paymentStatusRaw,
          served_by_name: result.creatorName,
          billed_by_name: result.billerName,
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "NOT_FOUND") {
        sendError(res, 404, "NOT_FOUND", "Order not found.");
        return;
      }
      if (msg === "NOT_COMPLETED") {
        sendError(res, 400, "INVALID_STATE", "Order must be completed before billing.");
        return;
      }
      if (msg === "ALREADY_BILLED") {
        sendError(res, 400, "ALREADY_BILLED", "This order already has a receipt.");
        return;
      }
      if (msg === "EMPTY_ORDER") {
        sendError(res, 400, "EMPTY_ORDER", "No billable items on this order.");
        return;
      }
      if (msg === "BAD_DISCOUNT" || msg === "DISCOUNT_MIN") {
        sendError(res, 400, "INVALID_DISCOUNT", "The selected discount cannot be applied.");
        return;
      }
      if (msg === "BAD_COUPON") {
        sendError(res, 400, "INVALID_COUPON", "The coupon cannot be applied.");
        return;
      }
      if (msg === "BAD_CHARGE") {
        sendError(res, 400, "INVALID_CHARGES", "One or more additional charges are invalid.");
        return;
      }
      if (msg === "BAD_PAYMENT_MODE") {
        sendError(res, 400, "INVALID_PAYMENT_MODE", "Invalid or inactive payment mode.");
        return;
      }
      if (msg === "CUSTOMER_RESOLVE_FAILED") {
        sendError(
          res,
          400,
          "CUSTOMER_LINK_FAILED",
          "Could not save the customer profile for this bill. Check name and phone, then try again."
        );
        return;
      }
      console.error("[orders/bill]", e);
      sendError(
        res,
        500,
        "BILL_FAILED",
        "Bill generation failed. No charges have been applied. Please try again."
      );
    }
  });
};
