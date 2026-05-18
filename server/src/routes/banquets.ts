import type { Request } from "express";
import { Router } from "express";
import { and, asc, desc, eq, inArray, like, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  banquets,
  banquetBookingStaff,
  banquetBookings,
  banquetReceipts,
  orders,
  outletConfig,
  paymentModes,
  receipts,
  roles,
  users,
} from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import {
  PHONE_VALIDATION_MESSAGE,
  isValidPhone,
  normalizePhoneDigits,
} from "../lib/phone-validation";
import { parseSqliteUtcMs } from "../lib/analytics-time";
import {
  emitBanquetUpdated,
  emitOrderCreated,
} from "../lib/order-events";
import { expirePastUpcomingBanquetBookings } from "../lib/expire-banquet-bookings";
import { outletLocalDateString } from "../lib/outlet-time";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";

const router = Router();

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const isAdminOrManager = (db: ReturnType<typeof getDb>, userId: number): boolean => {
  const row = db
    .select({ roleName: roles.name })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(eq(users.id, userId))
    .get();
  const roleName = row?.roleName?.toLowerCase?.() ?? "";
  return roleName === "admin" || roleName === "manager";
};

const intervalsOverlap = (aStart: number, aEnd: number, bStart: number, bEnd: number): boolean =>
  aStart < bEnd && bStart < aEnd;

const nextDailyReceiptNumberTx = (tx: ReturnType<typeof getDb>, serviceDateYmd: string): string => {
  const prefix = `${serviceDateYmd}-`;
  const pattern = `${prefix}%`;
  const lastR = tx
    .select({ n: receipts.receiptNumber })
    .from(receipts)
    .where(like(receipts.receiptNumber, pattern))
    .orderBy(desc(receipts.receiptNumber))
    .limit(1)
    .get();
  const lastB = tx
    .select({ n: banquetReceipts.receiptNumber })
    .from(banquetReceipts)
    .where(like(banquetReceipts.receiptNumber, pattern))
    .orderBy(desc(banquetReceipts.receiptNumber))
    .limit(1)
    .get();
  const parse = (s: string | undefined): number => {
    if (!s) {
      return 0;
    }
    const parts = s.split("-");
    const tail = parts[parts.length - 1];
    const n = Number.parseInt(tail ?? "", 10);
    return Number.isInteger(n) ? n : 0;
  };
  const next = Math.max(parse(lastR?.n), parse(lastB?.n)) + 1;
  return `${prefix}${String(next).padStart(5, "0")}`;
};

const computePaidSoFar = (
  db: ReturnType<typeof getDb>,
  bookingId: number
): number => {
  const row = db
    .select({ s: sql<number>`coalesce(sum(${banquetReceipts.amount}), 0)` })
    .from(banquetReceipts)
    .where(eq(banquetReceipts.bookingId, bookingId))
    .get();
  return Number(row?.s ?? 0);
};

type BanquetReceiptPrintPayload = {
  receipt_number: string;
  outlet: {
    shop_name: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    gstin: string | null;
    fssai_number: string | null;
    currency_symbol: string;
    currency_code: string;
  };
  booking: {
    id: number;
    banquet_name: string;
    customer_name: string;
    customer_phone: string | null;
    event_type: string;
    guest_count: number;
    start_time: string;
    end_time: string;
  };
  payment: {
    amount_paise: number;
    payment_mode_name: string;
    notes: string | null;
    issued_at: string;
    issued_by_name: string;
    payment_kind: "ADVANCE" | "PAYMENT" | "FINAL_SETTLEMENT";
    payment_index?: { current: number; total: number };
  };
  totals: {
    total_amount_paise: number;
    paid_so_far_paise: number;
    outstanding_paise: number;
  };
};

/**
 * Build the print payload for a banquet receipt row. `paymentKind` and the
 * optional `paymentIndex` are derived by the caller before this is invoked so
 * the helper can be reused both at booking time (advance) and when collecting
 * later payments.
 */
const buildBanquetReceiptPrintPayload = (
  db: ReturnType<typeof getDb>,
  banquetId: number,
  bookingId: number,
  receiptId: number,
  paymentKind: "ADVANCE" | "PAYMENT" | "FINAL_SETTLEMENT",
  paymentIndex?: { current: number; total: number }
): BanquetReceiptPrintPayload | null => {
  const outlet = db.select().from(outletConfig).limit(1).get();
  const joined = db
    .select({
      banquet_name: banquets.name,
      customer_name: banquetBookings.customerName,
      customer_phone: banquetBookings.customerPhone,
      event_type: banquetBookings.eventType,
      guest_count: banquetBookings.guestCount,
      start_time: banquetBookings.startTime,
      end_time: banquetBookings.endTime,
      total_amount: banquetBookings.totalAmount,
      receipt_number: banquetReceipts.receiptNumber,
      amount: banquetReceipts.amount,
      notes: banquetReceipts.notes,
      issued_at: banquetReceipts.issuedAt,
      payment_mode_name: paymentModes.name,
      issued_by_name: users.name,
    })
    .from(banquetReceipts)
    .innerJoin(banquetBookings, eq(banquetBookings.id, banquetReceipts.bookingId))
    .innerJoin(banquets, eq(banquets.id, banquetBookings.banquetId))
    .leftJoin(paymentModes, eq(paymentModes.id, banquetReceipts.paymentMethodId))
    .leftJoin(users, eq(users.id, banquetReceipts.issuedBy))
    .where(and(eq(banquetReceipts.id, receiptId), eq(banquetBookings.id, bookingId), eq(banquets.id, banquetId)))
    .get();
  if (!joined || !outlet) {
    return null;
  }
  const paidSoFar = computePaidSoFar(db, bookingId);
  return {
    receipt_number: joined.receipt_number,
    outlet: {
      shop_name: outlet.shopName,
      address: outlet.address ?? null,
      phone: outlet.phone ?? null,
      email: outlet.email ?? null,
      gstin: outlet.gstin ?? null,
      fssai_number: outlet.fssaiNumber ?? null,
      currency_symbol: outlet.currencySymbol,
      currency_code: outlet.currencyCode,
    },
    booking: {
      id: bookingId,
      banquet_name: joined.banquet_name,
      customer_name: joined.customer_name,
      customer_phone: joined.customer_phone ?? null,
      event_type: joined.event_type,
      guest_count: joined.guest_count,
      start_time: joined.start_time,
      end_time: joined.end_time,
    },
    payment: {
      amount_paise: joined.amount,
      payment_mode_name: joined.payment_mode_name ?? "—",
      notes: joined.notes ?? null,
      issued_at: joined.issued_at,
      issued_by_name: joined.issued_by_name ?? "—",
      payment_kind: paymentKind,
      payment_index: paymentIndex,
    },
    totals: {
      total_amount_paise: joined.total_amount,
      paid_so_far_paise: paidSoFar,
      outstanding_paise: Math.max(0, joined.total_amount - paidSoFar),
    },
  };
};

const derivePaymentKind = (
  totalAmount: number,
  paidSoFarAfter: number,
  isFirstReceipt: boolean
): "ADVANCE" | "PAYMENT" | "FINAL_SETTLEMENT" => {
  if (totalAmount > 0 && paidSoFarAfter >= totalAmount) {
    return "FINAL_SETTLEMENT";
  }
  return isFirstReceipt ? "ADVANCE" : "PAYMENT";
};

router.get("/bookings/upcoming", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const db = getDb();
  const outlet = db.select().from(outletConfig).limit(1).get();
  const tz = outlet?.timezone || "UTC";
  expirePastUpcomingBanquetBookings(db, branchId, tz);
  const today = outletLocalDateString(tz);
  const rows = db
    .select({
      id: banquetBookings.id,
      banquet_id: banquetBookings.banquetId,
      banquet_name: banquets.name,
      customer_name: banquetBookings.customerName,
      customer_phone: banquetBookings.customerPhone,
      event_type: banquetBookings.eventType,
      guest_count: banquetBookings.guestCount,
      start_time: banquetBookings.startTime,
      end_time: banquetBookings.endTime,
      status: banquetBookings.status,
      total_amount_paise: banquetBookings.totalAmount,
      paid_so_far_paise: sql<number>`coalesce((select sum(amount) from banquet_receipts where banquet_receipts.booking_id = ${banquetBookings.id}), 0)`,
    })
    .from(banquetBookings)
    .innerJoin(banquets, eq(banquets.id, banquetBookings.banquetId))
    .where(
      and(
        eq(banquets.branchId, branchId),
        or(eq(banquetBookings.branchId, branchId), sql`${banquetBookings.branchId} IS NULL`),
        inArray(banquetBookings.status, ["upcoming", "active"]),
        sql`substr(${banquetBookings.startTime}, 1, 10) >= ${today}`
      )
    )
    .orderBy(asc(banquetBookings.startTime))
    .all();
  sendSuccess(res, { bookings: rows });
});

router.get("/:id/bookings", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(banquetId)) {
    sendError(res, 400, "INVALID_ID", "Invalid banquet id.");
    return;
  }
  const db = getDb();
  const b = db.select().from(banquets).where(eq(banquets.id, banquetId)).get();
  if (!b) {
    sendError(res, 404, "NOT_FOUND", "Banquet not found.");
    return;
  }
  const rows = db
    .select()
    .from(banquetBookings)
    .where(eq(banquetBookings.banquetId, banquetId))
    .orderBy(asc(banquetBookings.startTime))
    .all();
  sendSuccess(res, { bookings: rows });
});

router.get("/:id/bookings/:bookingId", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  const bookingId = Number.parseInt(req.params.bookingId, 10);
  if (!Number.isInteger(banquetId) || !Number.isInteger(bookingId)) {
    sendError(res, 400, "INVALID_ID", "Invalid id.");
    return;
  }
  const db = getDb();
  const row = db
    .select({
      id: banquetBookings.id,
      banquet_id: banquetBookings.banquetId,
      banquet_name: banquets.name,
      customer_name: banquetBookings.customerName,
      customer_phone: banquetBookings.customerPhone,
      customer_email: banquetBookings.customerEmail,
      event_type: banquetBookings.eventType,
      guest_count: banquetBookings.guestCount,
      staff_count: banquetBookings.staffCount,
      start_time: banquetBookings.startTime,
      end_time: banquetBookings.endTime,
      payment_method_id: banquetBookings.paymentMethodId,
      advance_amount: banquetBookings.advanceAmount,
      advance_paid: banquetBookings.advancePaid,
      total_amount: banquetBookings.totalAmount,
      notes: banquetBookings.notes,
      status: banquetBookings.status,
      created_by: banquetBookings.createdBy,
      created_at: banquetBookings.createdAt,
      updated_at: banquetBookings.updatedAt,
    })
    .from(banquetBookings)
    .innerJoin(banquets, eq(banquets.id, banquetBookings.banquetId))
    .where(and(eq(banquetBookings.id, bookingId), eq(banquetBookings.banquetId, banquetId)))
    .get();
  if (!row) {
    sendError(res, 404, "NOT_FOUND", "Booking not found.");
    return;
  }
  const paidSoFar = computePaidSoFar(db, bookingId);
  sendSuccess(res, {
    booking: {
      ...row,
      paid_so_far_paise: paidSoFar,
      outstanding_paise: Math.max(0, row.total_amount - paidSoFar),
    },
  });
});

router.post("/:id/check-availability", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(banquetId)) {
    sendError(res, 400, "INVALID_ID", "Invalid banquet id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const startRaw = typeof body.start_time === "string" ? body.start_time.trim() : "";
  const endRaw = typeof body.end_time === "string" ? body.end_time.trim() : "";
  const startMs = parseSqliteUtcMs(startRaw);
  const endMs = parseSqliteUtcMs(endRaw);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    sendError(res, 400, "VALIDATION_ERROR", "Valid start_time and end_time required.");
    return;
  }
  if (endMs - startMs < 30 * 60 * 1000) {
    sendError(res, 400, "VALIDATION_ERROR", "Minimum duration is 30 minutes.");
    return;
  }
  const db = getDb();
  const conflicts = db
    .select()
    .from(banquetBookings)
    .where(
      and(
        eq(banquetBookings.banquetId, banquetId),
        inArray(banquetBookings.status, ["upcoming", "active"])
      )
    )
    .all();
  for (const c of conflicts) {
    const cs = parseSqliteUtcMs(c.startTime);
    const ce = parseSqliteUtcMs(c.endTime);
    if (Number.isFinite(cs) && Number.isFinite(ce) && intervalsOverlap(startMs, endMs, cs, ce)) {
      sendSuccess(res, {
        available: false,
        conflict: {
          start_time: c.startTime,
          end_time: c.endTime,
          customer_name: c.customerName,
        },
      });
      return;
    }
  }
  sendSuccess(res, { available: true });
});

router.post("/:id/bookings", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(banquetId)) {
    sendError(res, 400, "INVALID_ID", "Invalid banquet id.");
    return;
  }
  const db = getDb();
  if (!isAdminOrManager(db, userId)) {
    sendError(res, 403, "FORBIDDEN", "Only Admin and Manager roles can create banquet bookings.");
    return;
  }
  const banquetRow = db.select().from(banquets).where(eq(banquets.id, banquetId)).get();
  if (!banquetRow) {
    sendError(res, 404, "NOT_FOUND", "Banquet not found.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const customerName = typeof body.customer_name === "string" ? body.customer_name.trim() : "";
  const rawPhone = typeof body.customer_phone === "string" ? body.customer_phone : "";
  let customerPhone: string | null = null;
  if (rawPhone.trim()) {
    if (!isValidPhone(rawPhone)) {
      sendError(res, 400, "VALIDATION_ERROR", PHONE_VALIDATION_MESSAGE);
      return;
    }
    customerPhone = normalizePhoneDigits(rawPhone);
  }
  const customerEmail = typeof body.customer_email === "string" ? body.customer_email.trim() || null : null;
  const eventTypeRaw = typeof body.event_type === "string" ? body.event_type.trim() : "";
  const eventType = eventTypeRaw || "Banquet Event";
  const guestCount = Number(body.guest_count);
  const startRaw = typeof body.start_time === "string" ? body.start_time.trim() : "";
  const endRaw = typeof body.end_time === "string" ? body.end_time.trim() : "";
  const notes = typeof body.notes === "string" ? body.notes.trim() || null : null;
  const paymentMethodId =
    typeof body.payment_method_id === "number" && Number.isInteger(body.payment_method_id)
      ? body.payment_method_id
      : null;
  const advanceAmount =
    typeof body.advance_amount === "number" && Number.isFinite(body.advance_amount)
      ? Math.max(0, Math.trunc(body.advance_amount))
      : 0;
  const advancePaid = body.advance_paid === true || body.advance_paid === 1 || body.advance_paid === "1";
  const staffCount = Number.isFinite(Number(body.staff_count)) ? Math.max(0, Math.trunc(Number(body.staff_count))) : 1;
  const totalAmount =
    typeof body.total_amount === "number" && Number.isFinite(body.total_amount)
      ? Math.max(0, Math.trunc(body.total_amount))
      : 0;

  if (!customerName || !Number.isInteger(guestCount) || guestCount < 1) {
    sendError(res, 400, "VALIDATION_ERROR", "customer_name and guest_count are required.");
    return;
  }
  if (totalAmount <= 0) {
    sendError(res, 400, "VALIDATION_ERROR", "Total amount is required.");
    return;
  }
  if (advanceAmount > totalAmount) {
    sendError(res, 400, "VALIDATION_ERROR", "Advance amount cannot exceed total amount.");
    return;
  }
  if (advancePaid && advanceAmount > 0 && paymentMethodId == null) {
    sendError(res, 400, "VALIDATION_ERROR", "Select a payment mode for the advance.");
    return;
  }
  const startMs = parseSqliteUtcMs(startRaw);
  const endMs = parseSqliteUtcMs(endRaw);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    sendError(res, 400, "VALIDATION_ERROR", "Valid start and end times required.");
    return;
  }
  if (startMs <= Date.now()) {
    sendError(res, 400, "VALIDATION_ERROR", "Start time must be in the future.");
    return;
  }
  if (endMs - startMs < 30 * 60 * 1000) {
    sendError(res, 400, "VALIDATION_ERROR", "Minimum duration is 30 minutes.");
    return;
  }
  const conflicts = db
    .select()
    .from(banquetBookings)
    .where(
      and(
        eq(banquetBookings.banquetId, banquetId),
        inArray(banquetBookings.status, ["upcoming", "active"])
      )
    )
    .all();
  for (const c of conflicts) {
    const cs = parseSqliteUtcMs(c.startTime);
    const ce = parseSqliteUtcMs(c.endTime);
    if (Number.isFinite(cs) && Number.isFinite(ce) && intervalsOverlap(startMs, endMs, cs, ce)) {
      sendError(res, 400, "OVERLAP", "This time slot conflicts with an existing booking.");
      return;
    }
  }

  const outlet = db.select().from(outletConfig).limit(1).get();
  const activeBranch = req.branch;
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet not configured.");
    return;
  }
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }

  const now = new Date().toISOString();
  const serviceDate = outletLocalDateString(outlet.timezone);

  try {
    const result = db.transaction((tx) => {
      const ins = tx
        .insert(banquetBookings)
        .values({
          branchId: activeBranch.id,
          banquetId,
          customerName,
          customerPhone,
          customerEmail,
          eventType,
          guestCount,
          startTime: startRaw,
          endTime: endRaw,
          paymentMethodId,
          advanceAmount,
          advancePaid: advancePaid ? 1 : 0,
          totalAmount,
          notes,
          staffCount,
          status: "upcoming",
          createdBy: userId,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      if (!ins) {
        throw new Error("insert booking");
      }

      let advanceReceiptId: number | null = null;
      if (advancePaid && advanceAmount > 0) {
        const receiptNumber = nextDailyReceiptNumberTx(tx, serviceDate);
        const recIns = tx
          .insert(banquetReceipts)
          .values({
            bookingId: ins.id,
            receiptNumber,
            amount: advanceAmount,
            paymentMethodId,
            paymentStatus: "paid",
            notes: "Advance payment",
            issuedBy: userId,
            issuedAt: now,
            createdAt: now,
          })
          .returning()
          .get();
        advanceReceiptId = recIns?.id ?? null;
      }
      return { bookingId: ins.id, advanceReceiptId };
    });

    const createdBookingId = result.bookingId;

    insertAuditLog({
      userId,
      action: "BANQUET_BOOKED",
      entityType: "banquet",
      entityId: banquetId,
      oldValue: null,
      newValue: { booking_id: createdBookingId, total_amount: totalAmount, advance_amount: advanceAmount },
    });
    recordSyncEventFromRequest(req, "BANQUET_UPDATED", { banquet_id: banquetId, booking_id: createdBookingId });
    emitBanquetUpdated({
      banquet_id: banquetId,
      booking_id: createdBookingId,
      branch_id: activeBranch.id,
    });

    let advanceReceipt: BanquetReceiptPrintPayload | null = null;
    if (result.advanceReceiptId != null) {
      const paidAfter = computePaidSoFar(db, createdBookingId);
      const kind = derivePaymentKind(totalAmount, paidAfter, true);
      advanceReceipt = buildBanquetReceiptPrintPayload(
        db,
        banquetId,
        createdBookingId,
        result.advanceReceiptId,
        kind
      );
    }

    sendSuccess(res, { booking_id: createdBookingId, advance_receipt: advanceReceipt });
  } catch (e) {
    console.error("[banquets/book]", e);
    sendError(res, 500, "BOOK_FAILED", "Could not create booking.");
  }
});

router.put("/:id/bookings/:bookingId", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  const bookingId = Number.parseInt(req.params.bookingId, 10);
  if (!Number.isInteger(banquetId) || !Number.isInteger(bookingId)) {
    sendError(res, 400, "INVALID_ID", "Invalid id.");
    return;
  }
  const db = getDb();
  if (!isAdminOrManager(db, userId)) {
    sendError(res, 403, "FORBIDDEN", "Only Admin and Manager roles can edit banquet bookings.");
    return;
  }
  const booking = db
    .select()
    .from(banquetBookings)
    .where(and(eq(banquetBookings.id, bookingId), eq(banquetBookings.banquetId, banquetId)))
    .get();
  if (!booking) {
    sendError(res, 404, "NOT_FOUND", "Booking not found.");
    return;
  }
  if (booking.status !== "upcoming") {
    sendError(res, 400, "INVALID_STATUS", "Only upcoming bookings can be edited.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};

  const customerName =
    typeof body.customer_name === "string" && body.customer_name.trim().length > 0
      ? body.customer_name.trim()
      : booking.customerName;
  let customerPhone: string | null = booking.customerPhone;
  if (typeof body.customer_phone === "string") {
    const raw = body.customer_phone;
    if (!raw.trim()) {
      customerPhone = null;
    } else if (!isValidPhone(raw)) {
      sendError(res, 400, "VALIDATION_ERROR", PHONE_VALIDATION_MESSAGE);
      return;
    } else {
      customerPhone = normalizePhoneDigits(raw);
    }
  }
  const customerEmail =
    typeof body.customer_email === "string" ? body.customer_email.trim() || null : booking.customerEmail;
  const eventType =
    typeof body.event_type === "string" && body.event_type.trim().length > 0
      ? body.event_type.trim()
      : booking.eventType;
  const guestCount = (() => {
    if (body.guest_count === undefined || body.guest_count === null) {
      return booking.guestCount;
    }
    const n = Number(body.guest_count);
    return Number.isInteger(n) && n >= 1 ? n : booking.guestCount;
  })();
  const staffCount = (() => {
    if (body.staff_count === undefined || body.staff_count === null) {
      return booking.staffCount;
    }
    const n = Number(body.staff_count);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : booking.staffCount;
  })();
  const notes = typeof body.notes === "string" ? body.notes.trim() || null : booking.notes;

  const startRaw =
    typeof body.start_time === "string" && body.start_time.trim().length > 0
      ? body.start_time.trim()
      : booking.startTime;
  const endRaw =
    typeof body.end_time === "string" && body.end_time.trim().length > 0
      ? body.end_time.trim()
      : booking.endTime;

  const totalAmount = (() => {
    if (body.total_amount === undefined || body.total_amount === null) {
      return booking.totalAmount;
    }
    const n = Number(body.total_amount);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : booking.totalAmount;
  })();

  const startMs = parseSqliteUtcMs(startRaw);
  const endMs = parseSqliteUtcMs(endRaw);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    sendError(res, 400, "VALIDATION_ERROR", "Valid start and end times required.");
    return;
  }
  if (startMs <= Date.now()) {
    sendError(res, 400, "VALIDATION_ERROR", "Start time must be in the future.");
    return;
  }
  if (endMs - startMs < 30 * 60 * 1000) {
    sendError(res, 400, "VALIDATION_ERROR", "Minimum duration is 30 minutes.");
    return;
  }
  const banquetRow = db.select().from(banquets).where(eq(banquets.id, banquetId)).get();
  if (banquetRow && banquetRow.capacity > 0 && guestCount > banquetRow.capacity) {
    sendError(
      res,
      400,
      "VALIDATION_ERROR",
      `Guest count exceeds banquet capacity (${banquetRow.capacity}).`
    );
    return;
  }
  const paidSoFar = computePaidSoFar(db, bookingId);
  if (totalAmount < paidSoFar) {
    sendError(
      res,
      400,
      "VALIDATION_ERROR",
      `Total cannot be less than the already collected payments.`
    );
    return;
  }

  const conflicts = db
    .select()
    .from(banquetBookings)
    .where(
      and(
        eq(banquetBookings.banquetId, banquetId),
        inArray(banquetBookings.status, ["upcoming", "active"]),
        ne(banquetBookings.id, bookingId)
      )
    )
    .all();
  for (const c of conflicts) {
    const cs = parseSqliteUtcMs(c.startTime);
    const ce = parseSqliteUtcMs(c.endTime);
    if (Number.isFinite(cs) && Number.isFinite(ce) && intervalsOverlap(startMs, endMs, cs, ce)) {
      sendError(res, 400, "OVERLAP", "This time slot conflicts with another booking.");
      return;
    }
  }

  const now = new Date().toISOString();
  db
    .update(banquetBookings)
    .set({
      customerName,
      customerPhone,
      customerEmail,
      eventType,
      guestCount,
      staffCount,
      startTime: startRaw,
      endTime: endRaw,
      totalAmount,
      notes,
      updatedAt: now,
    })
    .where(eq(banquetBookings.id, bookingId))
    .run();

  insertAuditLog({
    userId,
    action: "BANQUET_BOOKING_UPDATED",
    entityType: "banquet_booking",
    entityId: bookingId,
    oldValue: {
      customer_name: booking.customerName,
      customer_phone: booking.customerPhone,
      customer_email: booking.customerEmail,
      event_type: booking.eventType,
      guest_count: booking.guestCount,
      staff_count: booking.staffCount,
      start_time: booking.startTime,
      end_time: booking.endTime,
      total_amount: booking.totalAmount,
      notes: booking.notes,
    },
    newValue: {
      customer_name: customerName,
      customer_phone: customerPhone,
      customer_email: customerEmail,
      event_type: eventType,
      guest_count: guestCount,
      staff_count: staffCount,
      start_time: startRaw,
      end_time: endRaw,
      total_amount: totalAmount,
      notes,
    },
  });
  recordSyncEventFromRequest(req, "BANQUET_UPDATED", {
    banquet_id: banquetId,
    booking_id: bookingId,
  });
  emitBanquetUpdated({
    banquet_id: banquetId,
    booking_id: bookingId,
    branch_id: booking.branchId ?? null,
  });

  sendSuccess(res, { ok: true });
});

router.put("/:id/bookings/:bookingId/cancel", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  const bookingId = Number.parseInt(req.params.bookingId, 10);
  if (!Number.isInteger(banquetId) || !Number.isInteger(bookingId)) {
    sendError(res, 400, "INVALID_ID", "Invalid id.");
    return;
  }
  const db = getDb();
  if (!isAdminOrManager(db, userId)) {
    sendError(res, 403, "FORBIDDEN", "Only Admin and Manager roles can cancel banquet bookings.");
    return;
  }
  const booking = db
    .select()
    .from(banquetBookings)
    .where(and(eq(banquetBookings.id, bookingId), eq(banquetBookings.banquetId, banquetId)))
    .get();
  if (!booking) {
    sendError(res, 404, "NOT_FOUND", "Booking not found.");
    return;
  }
  if (booking.status !== "upcoming") {
    sendError(res, 400, "INVALID_STATUS", "Only upcoming bookings can be cancelled.");
    return;
  }
  const startMs = parseSqliteUtcMs(booking.startTime);
  if (Number.isFinite(startMs) && Date.now() >= startMs) {
    sendError(res, 400, "INVALID_STATUS", "Booking has already started.");
    return;
  }
  const now = new Date().toISOString();
  db.update(banquetBookings).set({ status: "cancelled", updatedAt: now }).where(eq(banquetBookings.id, bookingId)).run();
  insertAuditLog({
    userId,
    action: "BANQUET_BOOKING_CANCELLED",
    entityType: "banquet_booking",
    entityId: bookingId,
    oldValue: { status: booking.status },
    newValue: { status: "cancelled" },
  });
  recordSyncEventFromRequest(req, "BANQUET_UPDATED", { banquet_id: banquetId });
  emitBanquetUpdated({ banquet_id: banquetId });
  sendSuccess(res, { ok: true });
});

router.put("/:id/bookings/:bookingId/activate", (req, res) => {
  if (!checkPermission(req, res, "CAN_MARK_ORDER_COMPLETED")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  const bookingId = Number.parseInt(req.params.bookingId, 10);
  if (!Number.isInteger(banquetId) || !Number.isInteger(bookingId)) {
    sendError(res, 400, "INVALID_ID", "Invalid id.");
    return;
  }
  const db = getDb();
  const booking = db
    .select()
    .from(banquetBookings)
    .where(and(eq(banquetBookings.id, bookingId), eq(banquetBookings.banquetId, banquetId)))
    .get();
  if (!booking) {
    sendError(res, 404, "NOT_FOUND", "Booking not found.");
    return;
  }
  if (booking.status !== "upcoming") {
    sendError(res, 400, "INVALID_STATUS", "Only upcoming bookings can be activated.");
    return;
  }
  const outlet = db.select().from(outletConfig).limit(1).get();
  const activeBranch = req.branch;
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet not configured.");
    return;
  }
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const serviceDate = outletLocalDateString(outlet.timezone);
  const now = new Date().toISOString();

  const existingOrder = db.select().from(orders).where(eq(orders.banquetBookingId, bookingId)).get();

  const orderId = db.transaction((tx) => {
    tx.update(banquetBookings).set({ status: "active", updatedAt: now }).where(eq(banquetBookings.id, bookingId)).run();
    if (existingOrder) {
      return existingOrder.id;
    }
    const ins = tx
      .insert(orders)
      .values({
        orderType: "BANQUET",
        status: "PENDING",
        tableId: null,
        customerId: null,
        customerName: booking.customerName,
        customerPhone: booking.customerPhone,
        customFieldValues: "{}",
        deliveryAddress: null,
        deliveryPerson: null,
        tokenNumber: null,
        banquetBookingId: bookingId,
        createdBy: userId,
        taxCalcModeSnapshot: outlet.taxCalcMode,
        branchId: activeBranch.id,
        serviceDate,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return ins?.id ?? null;
  });

  if (orderId === null) {
    sendError(res, 500, "ORDER_FAILED", "Could not create banquet order.");
    return;
  }

  if (!existingOrder) {
    emitOrderCreated({
      order_id: orderId,
      order_type: "BANQUET",
      table_id: null,
      created_by: userId,
      branch_id: activeBranch.id,
    });
  }

  insertAuditLog({
    userId,
    action: "BANQUET_ACTIVATED",
    entityType: "banquet",
    entityId: banquetId,
    oldValue: null,
    newValue: { booking_id: bookingId, order_id: orderId },
  });
  recordSyncEventFromRequest(req, "BANQUET_UPDATED", { banquet_id: banquetId });
  emitBanquetUpdated({ banquet_id: banquetId, branch_id: activeBranch.id });

  sendSuccess(res, { order_id: orderId });
});

/** List all banquet receipts for a booking with totals + outstanding. */
router.get("/:id/bookings/:bookingId/payments", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  const bookingId = Number.parseInt(req.params.bookingId, 10);
  if (!Number.isInteger(banquetId) || !Number.isInteger(bookingId)) {
    sendError(res, 400, "INVALID_ID", "Invalid id.");
    return;
  }
  const db = getDb();
  const booking = db
    .select()
    .from(banquetBookings)
    .where(and(eq(banquetBookings.id, bookingId), eq(banquetBookings.banquetId, banquetId)))
    .get();
  if (!booking) {
    sendError(res, 404, "NOT_FOUND", "Booking not found.");
    return;
  }
  const outlet = db.select().from(outletConfig).limit(1).get();
  const currencySymbol = outlet?.currencySymbol ?? "₹";
  const rows = db
    .select({
      id: banquetReceipts.id,
      receipt_number: banquetReceipts.receiptNumber,
      amount_paise: banquetReceipts.amount,
      payment_mode_id: banquetReceipts.paymentMethodId,
      payment_mode_name: paymentModes.name,
      payment_status: banquetReceipts.paymentStatus,
      notes: banquetReceipts.notes,
      issued_by_id: banquetReceipts.issuedBy,
      issued_by_name: users.name,
      issued_at: banquetReceipts.issuedAt,
    })
    .from(banquetReceipts)
    .leftJoin(paymentModes, eq(paymentModes.id, banquetReceipts.paymentMethodId))
    .leftJoin(users, eq(users.id, banquetReceipts.issuedBy))
    .where(eq(banquetReceipts.bookingId, bookingId))
    .orderBy(asc(banquetReceipts.issuedAt))
    .all();
  const paidSoFar = rows.reduce((sum, r) => sum + (r.amount_paise ?? 0), 0);
  sendSuccess(res, {
    booking_id: bookingId,
    total_amount_paise: booking.totalAmount,
    paid_so_far_paise: paidSoFar,
    outstanding_paise: Math.max(0, booking.totalAmount - paidSoFar),
    is_fully_paid: booking.totalAmount > 0 && paidSoFar >= booking.totalAmount,
    currency_symbol: currencySymbol,
    receipts: rows,
  });
});

/** Record a new payment against a booking (admin/manager only). Returns the print payload. */
router.post("/:id/bookings/:bookingId/payments", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  const bookingId = Number.parseInt(req.params.bookingId, 10);
  if (!Number.isInteger(banquetId) || !Number.isInteger(bookingId)) {
    sendError(res, 400, "INVALID_ID", "Invalid id.");
    return;
  }
  const db = getDb();
  if (!isAdminOrManager(db, userId)) {
    sendError(res, 403, "FORBIDDEN", "Only Admin and Manager roles can record banquet payments.");
    return;
  }
  const booking = db
    .select()
    .from(banquetBookings)
    .where(and(eq(banquetBookings.id, bookingId), eq(banquetBookings.banquetId, banquetId)))
    .get();
  if (!booking) {
    sendError(res, 404, "NOT_FOUND", "Booking not found.");
    return;
  }
  if (booking.status === "cancelled") {
    sendError(res, 400, "INVALID_STATUS", "Cannot record payments on a cancelled booking.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const amountRaw = Number(body.amount_paise);
  if (!Number.isFinite(amountRaw) || !Number.isInteger(amountRaw) || amountRaw <= 0) {
    sendError(res, 400, "VALIDATION_ERROR", "Payment amount must be greater than zero.");
    return;
  }
  const paymentMethodId = Number(body.payment_method_id);
  if (!Number.isInteger(paymentMethodId)) {
    sendError(res, 400, "VALIDATION_ERROR", "Payment mode is required.");
    return;
  }
  const pmRow = db.select().from(paymentModes).where(eq(paymentModes.id, paymentMethodId)).get();
  if (!pmRow || pmRow.isActive !== 1) {
    sendError(res, 400, "VALIDATION_ERROR", "Selected payment mode is not available.");
    return;
  }
  const notes = typeof body.notes === "string" && body.notes.trim().length > 0 ? body.notes.trim() : null;

  const paidBefore = computePaidSoFar(db, bookingId);
  if (booking.totalAmount <= 0) {
    sendError(res, 400, "VALIDATION_ERROR", "Booking has no total amount set. Edit the booking first.");
    return;
  }
  if (paidBefore + amountRaw > booking.totalAmount) {
    const remaining = Math.max(0, booking.totalAmount - paidBefore);
    sendError(
      res,
      400,
      "OVERPAYMENT",
      `Payment exceeds outstanding amount. Remaining due: ${remaining} (in paise).`
    );
    return;
  }

  const outlet = db.select().from(outletConfig).limit(1).get();
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet not configured.");
    return;
  }
  const serviceDate = outletLocalDateString(outlet.timezone);
  const now = new Date().toISOString();
  const isFirstReceipt = paidBefore === 0;

  let receiptId: number | null = null;
  try {
    receiptId = db.transaction((tx) => {
      const receiptNumber = nextDailyReceiptNumberTx(tx, serviceDate);
      const ins = tx
        .insert(banquetReceipts)
        .values({
          bookingId,
          receiptNumber,
          amount: amountRaw,
          paymentMethodId,
          paymentStatus: "paid",
          notes,
          issuedBy: userId,
          issuedAt: now,
          createdAt: now,
        })
        .returning()
        .get();
      return ins?.id ?? null;
    });
  } catch (e) {
    console.error("[banquets/payments/record]", e);
    sendError(res, 500, "PAYMENT_FAILED", "Could not record payment.");
    return;
  }
  if (receiptId === null) {
    sendError(res, 500, "PAYMENT_FAILED", "Could not record payment.");
    return;
  }

  const paidAfter = paidBefore + amountRaw;
  const kind = derivePaymentKind(booking.totalAmount, paidAfter, isFirstReceipt);

  insertAuditLog({
    userId,
    action: "BANQUET_PAYMENT_RECEIVED",
    entityType: "banquet_booking",
    entityId: bookingId,
    oldValue: { paid_so_far: paidBefore, outstanding: booking.totalAmount - paidBefore },
    newValue: {
      receipt_id: receiptId,
      amount: amountRaw,
      payment_mode_id: paymentMethodId,
      kind,
      paid_so_far: paidAfter,
      outstanding: booking.totalAmount - paidAfter,
    },
  });
  recordSyncEventFromRequest(req, "BANQUET_UPDATED", {
    banquet_id: banquetId,
    booking_id: bookingId,
  });
  emitBanquetUpdated({
    banquet_id: banquetId,
    booking_id: bookingId,
    branch_id: booking.branchId ?? null,
  });

  const print = buildBanquetReceiptPrintPayload(db, banquetId, bookingId, receiptId, kind);

  sendSuccess(res, {
    receipt: {
      id: receiptId,
      amount_paise: amountRaw,
      payment_mode_name: pmRow.name,
      issued_at: now,
      kind,
    },
    paid_so_far_paise: paidAfter,
    outstanding_paise: Math.max(0, booking.totalAmount - paidAfter),
    is_fully_paid: paidAfter >= booking.totalAmount,
    print,
  });
});

/** Re-print an existing banquet receipt. */
router.get("/:id/bookings/:bookingId/payments/:receiptId/print", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const banquetId = Number.parseInt(req.params.id, 10);
  const bookingId = Number.parseInt(req.params.bookingId, 10);
  const receiptId = Number.parseInt(req.params.receiptId, 10);
  if (!Number.isInteger(banquetId) || !Number.isInteger(bookingId) || !Number.isInteger(receiptId)) {
    sendError(res, 400, "INVALID_ID", "Invalid id.");
    return;
  }
  const db = getDb();
  const receipt = db
    .select({
      id: banquetReceipts.id,
      amount: banquetReceipts.amount,
      issued_at: banquetReceipts.issuedAt,
      total_amount: banquetBookings.totalAmount,
    })
    .from(banquetReceipts)
    .innerJoin(banquetBookings, eq(banquetBookings.id, banquetReceipts.bookingId))
    .where(and(eq(banquetReceipts.id, receiptId), eq(banquetBookings.id, bookingId), eq(banquetBookings.banquetId, banquetId)))
    .get();
  if (!receipt) {
    sendError(res, 404, "NOT_FOUND", "Receipt not found.");
    return;
  }

  // Reconstruct the kind by looking at the ordering of receipts.
  const allReceipts = db
    .select({ id: banquetReceipts.id, amount: banquetReceipts.amount, issued_at: banquetReceipts.issuedAt })
    .from(banquetReceipts)
    .where(eq(banquetReceipts.bookingId, bookingId))
    .orderBy(asc(banquetReceipts.issuedAt), asc(banquetReceipts.id))
    .all();
  const idx = allReceipts.findIndex((r) => r.id === receiptId);
  const paidThrough = allReceipts.slice(0, idx + 1).reduce((s, r) => s + r.amount, 0);
  const isFirst = idx === 0;
  const kind = derivePaymentKind(receipt.total_amount, paidThrough, isFirst);
  const paymentIndex = kind === "PAYMENT" ? { current: idx + 1, total: allReceipts.length } : undefined;

  const print = buildBanquetReceiptPrintPayload(db, banquetId, bookingId, receiptId, kind, paymentIndex);
  if (!print) {
    sendError(res, 500, "PRINT_FAILED", "Could not build receipt payload.");
    return;
  }
  sendSuccess(res, { print });
});

export const banquetsRouter = router;
