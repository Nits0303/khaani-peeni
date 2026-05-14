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
  couponCustomerUsage,
  coupons,
  customers,
  discounts,
  loyaltyConfig,
  loyaltyDealItems,
  loyaltyDeals,
  loyaltyTransactions,
  mergedTableMembers,
  mergedTables,
  orderItemModifiers,
  orderItems,
  orders,
  outletConfig,
  paymentModes,
  promoRules,
  receipts,
  restaurantTables,
  users,
} from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkCouponDatesInOutlet } from "../lib/coupon-dates";
import { outletLocalDateString } from "../lib/outlet-time";
import { computePromoDiscountPaise, evaluateActivePromos } from "../lib/promo-evaluator";
import { emitReceiptGenerated, emitTablesUnmerged } from "../lib/order-events";
import { insertAuditLog } from "../lib/audit-log";
import {
  isValidOrderPhone,
  normalizeOrderPhone,
  resolveOrCreateCustomerForOrder,
} from "../lib/customer-order-link";
import { invalidateAnalyticsCache } from "../lib/analytics-cache";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { runStockDeductionForOrder } from "../lib/stock-deduction-from-order";
import { emitToBranch } from "../socket/socket-registry";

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
    const activeBranch = req.branch;
    if (!outlet) {
      sendError(res, 500, "OUTLET_MISSING", "Outlet configuration is missing.");
      return;
    }
    if (!activeBranch) {
      sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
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

        // Sprint 24 (revision) — load loyalty config + the redeemed deal (if any) up-front
        // so subtotal/GST/points-deduction can all use the same snapshot.
        const cfg = tx
          .select()
          .from(loyaltyConfig)
          .where(eq(loyaltyConfig.branchId, activeBranch.id))
          .get();
        const loyaltyEnabled = cfg?.isEnabled === 1;
        const loyaltyDealId = orderRow.loyaltyDealId;
        let redeemedDeal: typeof loyaltyDeals.$inferSelect | null = null;
        if (loyaltyDealId != null) {
          // Even if loyalty has been disabled since the deal was applied to the order, we
          // honour the existing redemption — the items are already in the cart and stripping
          // them at billing time would be confusing for the cashier. The deduction itself is
          // gated on `loyaltyEnabled` below.
          redeemedDeal = tx.select().from(loyaltyDeals).where(eq(loyaltyDeals.id, loyaltyDealId)).get() ?? null;
        }

        const ois = tx
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, orderId))
          .orderBy(asc(orderItems.id))
          .all();

        const lines: BillingLineInput[] = [];
        const promoLineInputs: { variantId: number; lineTotalPaise: number }[] = [];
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
          if (it.isLoyaltyReward !== 1 && lineTotal > 0) {
            promoLineInputs.push({ variantId: it.variantId, lineTotalPaise: lineTotal });
          }
        }

        const subtotalCheck = lines.reduce((s, l) => s + l.lineTotalPaise, 0);

        // Sprint 24 (revision) — GST on free loyalty deal items. For each loyalty reward row
        // that's taxable, GST is calculated on the variant's original price. EXCLUSIVE mode
        // adds GST on top; INCLUSIVE mode extracts the embedded GST from the gift price.
        let loyaltyGstPaise = 0;
        const taxMode = outlet.taxMode === "INCLUSIVE" ? "INCLUSIVE" : "EXCLUSIVE";
        for (const it of ois) {
          if (it.isCancelled || it.isLoyaltyReward !== 1 || it.isTaxableSnapshot !== 1) {
            continue;
          }
          const giftPrice = (it.loyaltyGstBasePrice || 0) * it.quantity;
          if (giftPrice <= 0) continue;
          const gstAmt =
            taxMode === "INCLUSIVE"
              ? giftPrice - Math.round((giftPrice * 10000) / (10000 + outlet.gstRate))
              : Math.round((giftPrice * outlet.gstRate) / 10000);
          loyaltyGstPaise += gstAmt;
        }

        // A bill can be all-loyalty (subtotal = 0). It's still valid; we just need GST > 0
        // or skip the empty check to avoid bouncing zero-rupee receipts.
        if (subtotalCheck <= 0 && loyaltyGstPaise <= 0) {
          throw new Error("EMPTY_ORDER");
        }

        let discountInput: PredefinedDiscountCalcInput = { kind: "none" };
        let receiptDiscountType: string | null = null;
        let receiptDiscountValue: number | null = null;
        let receiptCouponCode: string | null = null;
        let discountDisplayName: string | null = null;
        let resolvedCouponRow: typeof coupons.$inferSelect | null = null;

        if (discountId !== null) {
          const dRow = tx.select().from(discounts).where(eq(discounts.id, discountId)).get();
          if (!dRow || dRow.isActive !== 1) {
            throw new Error("BAD_DISCOUNT");
          }
          if (dRow.appliesTo !== "ALL" && dRow.appliesTo !== orderRow.orderType) {
            throw new Error("BAD_DISCOUNT");
          }
          if (dRow.permissionLevel === "MANAGER") {
            const approved = body.manager_discount_approved === true || body.manager_discount_approved === 1;
            const canSelfApprove = (req.auth?.permissions ?? []).includes("CAN_CONFIGURE_SETTINGS");
            if (!approved && !canSelfApprove) {
              throw new Error("MANAGER_DISCOUNT_REQUIRED");
            }
          }
          if (dRow.discountSubtype === "HAPPY_HOUR") {
            if (!dRow.timeFrom || !dRow.timeTo || !dRow.applicableDays) {
              throw new Error("BAD_DISCOUNT");
            }
            const now = new Date();
            const day = now.getDay();
            const hm = now.toTimeString().slice(0, 5);
            let days: number[] = [];
            try {
              days = JSON.parse(dRow.applicableDays) as number[];
            } catch {
              days = [];
            }
            if (!days.includes(day) || hm < dRow.timeFrom || hm > dRow.timeTo) {
              throw new Error("HAPPY_HOUR_INACTIVE");
            }
          }
          if (subtotalCheck < dRow.minOrderAmount) {
            throw new Error("DISCOUNT_MIN");
          }
          if (dRow.discountType !== "PERCENTAGE" && dRow.discountType !== "FLAT") {
            throw new Error("BAD_DISCOUNT");
          }
          if (dRow.discountSubtype === "BOGO" && dRow.bogoGetVariantId != null) {
            let getSubtotal = 0;
            for (const it of ois) {
              if (it.isCancelled || it.variantId !== dRow.bogoGetVariantId) continue;
              const mods = tx.select().from(orderItemModifiers).where(eq(orderItemModifiers.orderItemId, it.id)).all();
              getSubtotal += lineTotalFromParts(
                it.priceSnapshot,
                it.quantity,
                mods.map((m) => ({ price_snapshot: m.priceSnapshot, quantity: m.quantity }))
              );
            }
            const bogoDiscount = getSubtotal > 0 ? Math.round((getSubtotal * dRow.bogoGetDiscountPercentage) / 10000) : 0;
            discountInput =
              bogoDiscount > 0
                ? { kind: "coupon", discountAmountPaise: Math.min(bogoDiscount, subtotalCheck) }
                : {
                    kind: "predefined",
                    discountType: dRow.discountType,
                    value: dRow.value,
                    maxDiscountCapPaise: dRow.maxDiscountCap,
                  };
          } else {
            discountInput = {
              kind: "predefined",
              discountType: dRow.discountType,
              value: dRow.value,
              maxDiscountCapPaise: dRow.maxDiscountCap,
            };
          }
          receiptDiscountType = dRow.discountType;
          receiptDiscountValue = dRow.value;
          discountDisplayName = dRow.name;
        } else if (couponCode) {
          const cRow = tx.select().from(coupons).where(sql`upper(${coupons.code}) = ${couponCode}`).get();
          if (!cRow) {
            throw new Error("BAD_COUPON");
          }
          // Sprint 24 (revision) — per-customer usage cap. If the coupon has a per-customer
          // limit and a customer is linked, check the usage table BEFORE running discount math.
          if (cRow.perCustomerLimit > 0) {
            if (receiptCustomerId == null) {
              throw new Error("COUPON_REQUIRES_CUSTOMER");
            }
            const usage = tx
              .select()
              .from(couponCustomerUsage)
              .where(
                and(
                  eq(couponCustomerUsage.couponId, cRow.id),
                  eq(couponCustomerUsage.customerId, receiptCustomerId)
                )
              )
              .get();
            if (usage && usage.timesUsed >= cRow.perCustomerLimit) {
              throw new Error("COUPON_PER_CUSTOMER_LIMIT");
            }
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
          resolvedCouponRow = cRow;
        }

        // Sprint 25 — promo rule auto/manual application. A promo and a manual discount /
        // coupon are mutually exclusive on a single bill. If both are present we reject so
        // the cashier can pick one explicitly. When only the promo is present we re-evaluate
        // it server-side against the current outlet time + service mode and reject if it is
        // no longer active (e.g. window expired between staging and billing).
        let appliedPromoId: number | null = null;
        let appliedPromoName: string | null = null;
        if (orderRow.appliedPromoId != null) {
          if (discountId !== null || couponCode) {
            throw new Error("PROMO_AND_DISCOUNT");
          }
          const promoRow = tx.select().from(promoRules).where(eq(promoRules.id, orderRow.appliedPromoId)).get();
          if (!promoRow || promoRow.isActive !== 1) {
            throw new Error("PROMO_INACTIVE");
          }
          const tz = outletTimezoneOrUtc(outlet);
          const active = evaluateActivePromos({
            branchId: orderRow.branchId,
            serviceMode: orderRow.orderType,
            timeZone: tz,
          });
          const match = active.find((p) => p.id === promoRow.id);
          if (!match) {
            throw new Error("PROMO_INACTIVE");
          }
          const promoDiscount = computePromoDiscountPaise(match, promoLineInputs);
          if (promoDiscount > 0) {
            const capped = Math.min(promoDiscount, subtotalCheck);
            discountInput = { kind: "coupon", discountAmountPaise: capped };
            receiptDiscountType = "PROMO";
            receiptDiscountValue = capped;
            discountDisplayName = promoRow.name;
            appliedPromoId = promoRow.id;
            appliedPromoName = promoRow.name;
          } else {
            // No matching lines means the promo can't actually take effect on this bill.
            // Clear the stamped promo so the receipt and audit log don't claim a discount
            // was applied when it wasn't.
            tx.update(orders)
              .set({ appliedPromoId: null, updatedAt: nowIso() })
              .where(eq(orders.id, orderId))
              .run();
          }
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
          extraTaxAmountPaise: loyaltyGstPaise,
        });

        const serviceDate = outletLocalDateString(outlet.timezone);
        const prefix = `${activeBranch.code}-${serviceDate}-`;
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

        // Sprint 24 (revision) — points to deduct (deal redemption) and points earned. Both
        // run inside the same transaction as the receipt insert, so a rollback unwinds them.
        let pointsToDeduct = 0;
        if (redeemedDeal && loyaltyEnabled && receiptCustomerId != null) {
          pointsToDeduct = redeemedDeal.pointsRequired;
          const cust = tx.select().from(customers).where(eq(customers.id, receiptCustomerId)).get();
          if (!cust || cust.loyaltyPoints < pointsToDeduct) {
            // Insufficient balance at billing time. Tell the cashier so they can either drop
            // the deal or top up the points before retrying.
            throw new Error("LOYALTY_INSUFFICIENT");
          }
        }

        // Earning is on PAID subtotal only — loyalty items at ₹0 already don't contribute to
        // `subtotalCheck`, so we just feed the post-discount paid subtotal into the formula.
        let pointsEarned = 0;
        if (loyaltyEnabled && receiptCustomerId != null && cfg) {
          const earnBase = calc.discountedSubtotalPaise; // post-discount, pre-tax
          if (earnBase > 0 && cfg.earnPerAmount > 0) {
            pointsEarned = Math.floor((earnBase / cfg.earnPerAmount) * cfg.earnPoints);
          }
        }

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
            loyaltyPointsDeducted: pointsToDeduct,
            loyaltyPointsEarned: pointsEarned,
            appliedPromoId: appliedPromoId,
            appliedPromoName: appliedPromoName,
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
          if (resolvedCouponRow) {
            tx
              .update(coupons)
              .set({ timesUsed: sql`${coupons.timesUsed} + 1` })
              .where(eq(coupons.id, resolvedCouponRow.id))
              .run();
            // Sprint 24 (revision) — UPSERT per-customer usage so the cap can be enforced.
            // No-op when `perCustomerLimit = 0`, but we always record so toggling the cap on
            // later still reflects historical usage.
            if (receiptCustomerId != null) {
              const existingUsage = tx
                .select()
                .from(couponCustomerUsage)
                .where(
                  and(
                    eq(couponCustomerUsage.couponId, resolvedCouponRow.id),
                    eq(couponCustomerUsage.customerId, receiptCustomerId)
                  )
                )
                .get();
              if (existingUsage) {
                tx
                  .update(couponCustomerUsage)
                  .set({ timesUsed: existingUsage.timesUsed + 1, updatedAt: nowIso() })
                  .where(eq(couponCustomerUsage.id, existingUsage.id))
                  .run();
              } else {
                tx
                  .insert(couponCustomerUsage)
                  .values({
                    couponId: resolvedCouponRow.id,
                    customerId: receiptCustomerId,
                    timesUsed: 1,
                    updatedAt: nowIso(),
                  })
                  .run();
              }
            }
          }
        }

        if (receiptCustomerId != null) {
          const cust = tx.select().from(customers).where(eq(customers.id, receiptCustomerId)).get();
          if (cust) {
            // Net point change = -deducted + earned. Apply both in one update to avoid an
            // intermediate state that void-reversal could observe.
            const newBalance = Math.max(0, cust.loyaltyPoints - pointsToDeduct + pointsEarned);
            tx
              .update(customers)
              .set({
                visitCount: cust.visitCount + 1,
                totalSpend: cust.totalSpend + calc.finalTotalPaise,
                lastVisit: nowIso(),
                loyaltyPoints: newBalance,
                updatedAt: nowIso(),
              })
              .where(eq(customers.id, receiptCustomerId))
              .run();

            if (pointsToDeduct > 0) {
              tx.insert(loyaltyTransactions)
                .values({
                  customerId: receiptCustomerId,
                  branchId: orderRow.branchId ?? activeBranch.id,
                  type: "REDEEM",
                  points: pointsToDeduct,
                  referenceType: "RECEIPT",
                  referenceId: ins.id,
                  notes: redeemedDeal ? `Redeemed: ${redeemedDeal.name}` : null,
                  createdAt: nowIso(),
                })
                .run();
            }
            if (pointsEarned > 0) {
              tx.insert(loyaltyTransactions)
                .values({
                  customerId: receiptCustomerId,
                  branchId: orderRow.branchId ?? activeBranch.id,
                  type: "EARN",
                  points: pointsEarned,
                  referenceType: "RECEIPT",
                  referenceId: ins.id,
                  notes: null,
                  createdAt: nowIso(),
                })
                .run();
            }
          }
        }

        tx.insert(auditLogs)
          .values({
            userId,
            action: "RECEIPT_GENERATED",
            entityType: "receipt",
            entityId: ins.id,
            oldValue: null,
            newValue: JSON.stringify({
              total_amount: calc.finalTotalPaise,
              order_id: orderId,
              loyalty_deal_id: redeemedDeal?.id ?? null,
              loyalty_points_deducted: pointsToDeduct,
              loyalty_points_earned: pointsEarned,
            }),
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

        // Re-read customer for the response so the frontend sees the post-bill balance.
        const finalCustomer =
          receiptCustomerId != null
            ? tx.select().from(customers).where(eq(customers.id, receiptCustomerId)).get()
            : null;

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
          loyaltyGstPaise,
          redeemedDeal,
          pointsToDeduct,
          pointsEarned,
          customerLoyaltyPoints: finalCustomer?.loyaltyPoints ?? null,
          receiptCustomerId,
        };
      });

      emitReceiptGenerated({
        receipt_id: result.receipt.id,
        order_id: orderId,
        table_id: result.orderRow.tableId,
        total_amount: result.receipt.totalAmount,
        branch_id: result.orderRow.branchId,
      });

      // Sprint 26 — auto-unmerge: if this billed order was the shared order for a merge
      // group, dissolve the group now so every member table is released back to "available".
      // Best-effort and outside the billing transaction — failure here must not roll back
      // the receipt that has already been committed.
      try {
        const dbX = getDb();
        const activeMerge = dbX
          .select()
          .from(mergedTables)
          .where(and(eq(mergedTables.orderId, orderId), eq(mergedTables.isActive, 1)))
          .get();
        if (activeMerge) {
          const memberRows = dbX
            .select({ tableId: mergedTableMembers.tableId })
            .from(mergedTableMembers)
            .where(eq(mergedTableMembers.mergeId, activeMerge.id))
            .all();
          const affectedTableIds = memberRows.map((m) => m.tableId);
          dbX
            .delete(mergedTableMembers)
            .where(eq(mergedTableMembers.mergeId, activeMerge.id))
            .run();
          dbX
            .update(mergedTables)
            .set({ isActive: 0 })
            .where(eq(mergedTables.id, activeMerge.id))
            .run();
          insertAuditLog({
            userId,
            branchId: result.orderRow.branchId ?? null,
            action: "TABLES_AUTO_UNMERGED",
            entityType: "merge",
            entityId: activeMerge.id,
            oldValue: { table_ids: affectedTableIds },
            newValue: { trigger: "BILLING_COMPLETED", order_id: orderId, receipt_id: result.receipt.id },
          });
          recordSyncEventFromRequest(req, "TABLES_UNMERGED", {
            merge_id: activeMerge.id,
            affected_table_ids: affectedTableIds,
            branch_id: result.orderRow.branchId,
            trigger: "BILLING_COMPLETED",
          });
          emitTablesUnmerged({
            merge_id: activeMerge.id,
            affected_table_ids: affectedTableIds,
            branch_id: result.orderRow.branchId,
          });
        }
      } catch (autoUnmergeErr) {
        console.error("[orders/bill] auto-unmerge failed", autoUnmergeErr);
      }

      // Sprint 24 (revision) — per-customer realtime point updates. Drives the customer
      // detail view's live balance. Best-effort; failure here doesn't roll back the bill.
      if (result.receiptCustomerId != null && result.customerLoyaltyPoints != null) {
        try {
          emitToBranch(result.orderRow.branchId ?? null, "LOYALTY_POINTS_UPDATED", {
            customer_id: result.receiptCustomerId,
            new_balance: result.customerLoyaltyPoints,
          });
        } catch {
          /* ignore */
        }
      }

      recordSyncEventFromRequest(req, "RECEIPT_GENERATED", {
        receipt_id: result.receipt.id,
        order_id: orderId,
        table_id: result.orderRow.tableId,
        total_amount: result.receipt.totalAmount,
        payment_status: result.receipt.paymentStatus,
      });

      invalidateAnalyticsCache();

      setImmediate(() => {
        runStockDeductionForOrder(orderId, result.receipt.id, userId, result.orderRow.branchId ?? undefined);
      });

      const printLines: {
        item_name: string;
        variant_name: string;
        qty: number;
        unit_price_paise: number;
        line_total_paise: number;
        is_taxable: boolean;
        is_loyalty_reward: boolean;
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
          is_loyalty_reward: it.isLoyaltyReward === 1,
          modifiers: mods.map((m) => ({
            name: m.modifierNameSnapshot,
            qty: m.quantity,
            price_each_paise: m.priceSnapshot,
          })),
        });
      }

      // Look up the deal items so the response can show what the cashier handed out.
      let loyaltyRedemption: {
        deal_id: number;
        deal_name: string;
        points_deducted: number;
      } | null = null;
      if (result.redeemedDeal && result.pointsToDeduct > 0) {
        loyaltyRedemption = {
          deal_id: result.redeemedDeal.id,
          deal_name: result.redeemedDeal.name,
          points_deducted: result.pointsToDeduct,
        };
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
          loyalty_points_deducted: result.receipt.loyaltyPointsDeducted,
          loyalty_points_earned: result.receipt.loyaltyPointsEarned,
          loyalty_gst_amount_paise: result.loyaltyGstPaise,
          round_off_amount: result.receipt.roundOffAmount,
          additional_charges_amount: result.receipt.additionalChargesAmount,
          billed_at: result.receipt.billedAt,
        },
        loyalty: {
          points_earned: result.pointsEarned,
          points_deducted: result.pointsToDeduct,
          new_balance: result.customerLoyaltyPoints,
          redemption: loyaltyRedemption,
          gst_amount_paise: result.loyaltyGstPaise,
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
            loyalty_gst_amount_paise: result.calc.loyaltyGstAmountPaise,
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
          loyalty: {
            points_earned: result.pointsEarned,
            points_deducted: result.pointsToDeduct,
            new_balance: result.customerLoyaltyPoints,
          },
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
      if (msg === "PROMO_AND_DISCOUNT") {
        sendError(
          res,
          400,
          "PROMO_AND_DISCOUNT",
          "An auto-applied promo is on this order. Remove the promo first or clear the manual discount/coupon."
        );
        return;
      }
      if (msg === "PROMO_INACTIVE") {
        sendError(
          res,
          400,
          "PROMO_INACTIVE",
          "The applied promo is no longer active. Remove it from the order and try again."
        );
        return;
      }
      if (msg === "MANAGER_DISCOUNT_REQUIRED") {
        sendError(res, 403, "MANAGER_DISCOUNT_REQUIRED", "Manager/Admin approval is required for this discount.");
        return;
      }
      if (msg === "HAPPY_HOUR_INACTIVE") {
        sendError(res, 400, "HAPPY_HOUR_INACTIVE", "This Happy Hour discount is not available right now.");
        return;
      }
      if (msg === "BAD_COUPON") {
        sendError(res, 400, "INVALID_COUPON", "The coupon cannot be applied.");
        return;
      }
      if (msg === "COUPON_PER_CUSTOMER_LIMIT") {
        sendError(
          res,
          400,
          "COUPON_PER_CUSTOMER_LIMIT",
          "This coupon has already been used the maximum number of times by this customer."
        );
        return;
      }
      if (msg === "COUPON_REQUIRES_CUSTOMER") {
        sendError(
          res,
          400,
          "COUPON_REQUIRES_CUSTOMER",
          "This coupon is per-customer limited. Link a customer to the order before applying."
        );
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
      if (msg === "LOYALTY_INSUFFICIENT") {
        sendError(
          res,
          400,
          "LOYALTY_INSUFFICIENT",
          "Customer no longer has enough loyalty points for the staged deal. Remove the deal and try again."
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
// Reference loyaltyDealItems via at-runtime binding in case unused-import lints fire after future refactors.
void loyaltyDealItems;
