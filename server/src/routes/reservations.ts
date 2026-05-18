import { Router } from "express";
import type { Request } from "express";
import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  banquets,
  banquetBookings,
  customers,
  floors,
  orders,
  outletConfig,
  reservations,
  restaurantTables,
} from "../db/schema";
import { expirePastUpcomingBanquetBookings } from "../lib/expire-banquet-bookings";
import { sendError, sendSuccess } from "../lib/api-response";
import { insertAuditLog } from "../lib/audit-log";
import { checkPermission } from "../lib/permissions";
import { branchEqLex } from "../lib/promo-evaluator";
import { outletLocalDateString } from "../lib/outlet-time";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { emitToBranch } from "../socket/socket-registry";
import {
  PHONE_VALIDATION_MESSAGE,
  isValidPhone,
  normalizePhoneDigits,
} from "../lib/phone-validation";

/**
 * Sprint 25 — Table Reservations.
 *
 * - All endpoints branch-scoped via `req.branch?.id`.
 * - Listing endpoints require `ACCESS_ORDERS`. Create/edit/cancel/start-order require
 *   `CAN_MANAGE_RESERVATIONS` (Admin/Manager/Cashier/Waiter by default).
 * - Status transitions are validated server-side.
 */

const router = Router();

const VALID_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "ARRIVED",
  "CANCELLED",
  "NO_SHOW",
  "LATE",
  "COMPLETED",
] as const;
type ResStatus = (typeof VALID_STATUSES)[number];

const ALLOWED_TRANSITIONS: Record<ResStatus, ResStatus[]> = {
  PENDING: ["CONFIRMED", "ARRIVED", "CANCELLED", "NO_SHOW", "LATE"],
  CONFIRMED: ["ARRIVED", "CANCELLED", "NO_SHOW", "LATE"],
  ARRIVED: ["COMPLETED", "CANCELLED"],
  LATE: ["ARRIVED", "CANCELLED", "NO_SHOW"],
  CANCELLED: [],
  NO_SHOW: [],
  COMPLETED: [],
};

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const requireBranchId = (req: Request, res: Parameters<typeof sendError>[0]): string | null => {
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return branchId;
};

const getOutletTimezone = (branchId: string): string => {
  const db = getDb();
  const cfg = db
    .select({ timezone: outletConfig.timezone })
    .from(outletConfig)
    .where(branchEqLex(outletConfig.branchId, branchId))
    .get();
  return cfg?.timezone || "UTC";
};

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

const minutesFromHHMM = (hhmm: string): number => {
  const m = HHMM_RE.exec(hhmm);
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
};

const minutesToHHMM = (mins: number): string => {
  const m = ((mins % (24 * 60)) + 24 * 60) % (24 * 60);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${String(h).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
};

const overlaps = (
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): boolean => aStart < bEnd && bStart < aEnd;

const ACTIVE_RES_STATUSES = ["PENDING", "CONFIRMED", "ARRIVED", "LATE"] as const;

const serializeReservation = (
  r: typeof reservations.$inferSelect,
  tableName: string | null,
  customerName: string | null
): Record<string, unknown> => ({
  id: r.id,
  branch_id: r.branchId,
  guest_name: r.guestName,
  phone: r.phone,
  email: r.email,
  customer_id: r.customerId,
  customer_name: customerName,
  reservation_date: r.reservationDate,
  start_time: r.startTime,
  duration_minutes: r.durationMinutes,
  party_size: r.partySize,
  table_id: r.tableId,
  table_name: tableName,
  floor_id: r.floorId,
  status: r.status,
  special_requests: r.specialRequests,
  order_id: r.orderId,
  is_late_flagged: r.isLateFlagged === 1,
  created_by: r.createdBy,
  created_at: r.createdAt,
  updated_at: r.updatedAt,
});

const loadReservationWithJoin = (
  branchId: string,
  id: number
): {
  reservation: typeof reservations.$inferSelect;
  table_name: string | null;
  customer_name: string | null;
} | null => {
  const db = getDb();
  const r = db
    .select()
    .from(reservations)
    .where(and(eq(reservations.id, id), branchEqLex(reservations.branchId, branchId)))
    .get();
  if (!r) return null;
  let tableName: string | null = null;
  if (r.tableId !== null && r.tableId !== undefined) {
    const t = db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, r.tableId)).get();
    tableName = t?.name ?? null;
  }
  let customerName: string | null = null;
  if (r.customerId !== null && r.customerId !== undefined) {
    const c = db.select({ name: customers.name }).from(customers).where(eq(customers.id, r.customerId)).get();
    customerName = c?.name ?? null;
  }
  return { reservation: r, table_name: tableName, customer_name: customerName };
};

/** Returns true when an existing active reservation overlaps the requested window for this table. */
const tableHasOverlap = (
  branchId: string,
  tableId: number,
  date: string,
  startMins: number,
  endMins: number,
  excludeId?: number
): boolean => {
  const db = getDb();
  const rows = db
    .select({
      id: reservations.id,
      startTime: reservations.startTime,
      durationMinutes: reservations.durationMinutes,
    })
    .from(reservations)
    .where(
      and(
        branchEqLex(reservations.branchId, branchId),
        eq(reservations.tableId, tableId),
        eq(reservations.reservationDate, date),
        sql`${reservations.status} IN ('PENDING','CONFIRMED','ARRIVED','LATE')`
      )
    )
    .all();
  for (const r of rows) {
    if (excludeId && r.id === excludeId) continue;
    const aStart = minutesFromHHMM(r.startTime);
    if (aStart < 0) continue;
    const aEnd = aStart + Math.max(0, r.durationMinutes);
    if (overlaps(aStart, aEnd, startMins, endMins)) {
      return true;
    }
  }
  return false;
};

router.get("/active-today", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const tz = getOutletTimezone(branchId);
  const today = outletLocalDateString(tz);
  const db = getDb();
  const rows = db
    .select({
      id: reservations.id,
      branchId: reservations.branchId,
      guestName: reservations.guestName,
      phone: reservations.phone,
      email: reservations.email,
      customerId: reservations.customerId,
      reservationDate: reservations.reservationDate,
      startTime: reservations.startTime,
      durationMinutes: reservations.durationMinutes,
      partySize: reservations.partySize,
      tableId: reservations.tableId,
      floorId: reservations.floorId,
      status: reservations.status,
      specialRequests: reservations.specialRequests,
      orderId: reservations.orderId,
      isLateFlagged: reservations.isLateFlagged,
      createdBy: reservations.createdBy,
      createdAt: reservations.createdAt,
      updatedAt: reservations.updatedAt,
      table_name: restaurantTables.name,
    })
    .from(reservations)
    .leftJoin(restaurantTables, eq(restaurantTables.id, reservations.tableId))
    .where(
      and(
        branchEqLex(reservations.branchId, branchId),
        eq(reservations.reservationDate, today),
        sql`${reservations.status} IN ('PENDING','CONFIRMED','ARRIVED','LATE')`
      )
    )
    .orderBy(asc(reservations.startTime))
    .all();
  sendSuccess(res, {
    reservations: rows.map((r) =>
      serializeReservation(
        {
          id: r.id,
          branchId: r.branchId,
          guestName: r.guestName,
          phone: r.phone,
          email: r.email,
          customerId: r.customerId,
          reservationDate: r.reservationDate,
          startTime: r.startTime,
          durationMinutes: r.durationMinutes,
          partySize: r.partySize,
          tableId: r.tableId,
          floorId: r.floorId,
          status: r.status,
          specialRequests: r.specialRequests,
          orderId: r.orderId,
          isLateFlagged: r.isLateFlagged,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        },
        r.table_name,
        null
      )
    ),
    today,
  });
});

router.get("/availability", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;

  const date = typeof req.query.date === "string" ? req.query.date.trim() : "";
  if (!YMD_RE.test(date)) {
    sendError(res, 400, "VALIDATION_ERROR", "date must be YYYY-MM-DD.");
    return;
  }
  const partySize = Math.max(1, Math.floor(Number(req.query.party_size ?? 2)));
  const duration = Math.max(15, Math.floor(Number(req.query.duration_minutes ?? 60)));

  const db = getDb();
  const tableRows = db
    .select({ id: restaurantTables.id, seatCount: restaurantTables.seatCount })
    .from(restaurantTables)
    .where(and(branchEqLex(restaurantTables.branchId, branchId), eq(restaurantTables.isActive, 1)))
    .all();
  const totalSeats = tableRows.reduce((sum, t) => sum + (t.seatCount ?? t.seatCount ?? 0), 0);

  const existing = db
    .select({
      id: reservations.id,
      startTime: reservations.startTime,
      durationMinutes: reservations.durationMinutes,
      partySize: reservations.partySize,
    })
    .from(reservations)
    .where(
      and(
        branchEqLex(reservations.branchId, branchId),
        eq(reservations.reservationDate, date),
        sql`${reservations.status} IN ('PENDING','CONFIRMED','ARRIVED','LATE')`
      )
    )
    .all();

  // Full-day window in 15-min steps. The picker UI groups these into Morning /
  // Afternoon / Evening / Late-night sections so the long list stays scannable,
  // and individual venues can use whichever band fits their operation
  // (breakfast cafes, late-night bars, 24h hotels, etc.). When dedicated
  // operating-hours settings are added later, this is the single place to read
  // them from.
  const startWindowMins = 0;
  const endWindowMins = 24 * 60;
  const slots: { time: string; available_seats: number; is_available: boolean }[] = [];
  for (let t = startWindowMins; t < endWindowMins; t += 15) {
    const slotStart = t;
    const slotEnd = t + duration;
    let consumed = 0;
    for (const r of existing) {
      const aStart = minutesFromHHMM(r.startTime);
      if (aStart < 0) continue;
      const aEnd = aStart + Math.max(0, r.durationMinutes);
      if (overlaps(aStart, aEnd, slotStart, slotEnd)) {
        consumed += r.partySize;
      }
    }
    const available = Math.max(0, totalSeats - consumed);
    slots.push({
      time: minutesToHHMM(slotStart),
      available_seats: available,
      is_available: available >= partySize,
    });
  }
  sendSuccess(res, { slots, total_seats: totalSeats });
});

router.get("/calendar-markers", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const fromRaw = typeof req.query.from === "string" ? req.query.from.trim() : "";
  const toRaw = typeof req.query.to === "string" ? req.query.to.trim() : "";
  if (!YMD_RE.test(fromRaw) || !YMD_RE.test(toRaw) || fromRaw > toRaw) {
    sendError(res, 400, "VALIDATION_ERROR", "from and to must be YYYY-MM-DD with from <= to.");
    return;
  }
  const tz = getOutletTimezone(branchId);
  const db = getDb();
  expirePastUpcomingBanquetBookings(db, branchId, tz);
  const today = outletLocalDateString(tz);
  const rangeFrom = fromRaw < today ? today : fromRaw;
  if (rangeFrom > toRaw) {
    sendSuccess(res, { dates: [] });
    return;
  }

  const resDates = db
    .selectDistinct({ d: reservations.reservationDate })
    .from(reservations)
    .where(
      and(
        branchEqLex(reservations.branchId, branchId),
        sql`${reservations.reservationDate} >= ${rangeFrom}`,
        sql`${reservations.reservationDate} <= ${toRaw}`,
        sql`${reservations.status} IN ('PENDING','CONFIRMED','ARRIVED','LATE')`
      )
    )
    .all();

  const banquetDates = db
    .selectDistinct({ d: sql<string>`substr(${banquetBookings.startTime}, 1, 10)` })
    .from(banquetBookings)
    .innerJoin(banquets, eq(banquets.id, banquetBookings.banquetId))
    .where(
      and(
        branchEqLex(banquets.branchId, branchId),
        or(branchEqLex(banquetBookings.branchId, branchId), sql`${banquetBookings.branchId} IS NULL`),
        sql`substr(${banquetBookings.startTime}, 1, 10) >= ${rangeFrom}`,
        sql`substr(${banquetBookings.startTime}, 1, 10) <= ${toRaw}`,
        sql`${banquetBookings.status} IN ('upcoming', 'active')`
      )
    )
    .all();

  const dates = new Set<string>();
  for (const r of resDates) {
    if (r.d) dates.add(r.d);
  }
  for (const r of banquetDates) {
    if (r.d) dates.add(r.d);
  }
  sendSuccess(res, { dates: [...dates].sort() });
});

router.get("/upcoming", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const tz = getOutletTimezone(branchId);
  const today = outletLocalDateString(tz);
  const db = getDb();
  const rows = db
    .select({
      id: reservations.id,
      branchId: reservations.branchId,
      guestName: reservations.guestName,
      phone: reservations.phone,
      email: reservations.email,
      customerId: reservations.customerId,
      reservationDate: reservations.reservationDate,
      startTime: reservations.startTime,
      durationMinutes: reservations.durationMinutes,
      partySize: reservations.partySize,
      tableId: reservations.tableId,
      floorId: reservations.floorId,
      status: reservations.status,
      specialRequests: reservations.specialRequests,
      orderId: reservations.orderId,
      isLateFlagged: reservations.isLateFlagged,
      createdBy: reservations.createdBy,
      createdAt: reservations.createdAt,
      updatedAt: reservations.updatedAt,
      table_name: restaurantTables.name,
    })
    .from(reservations)
    .leftJoin(restaurantTables, eq(restaurantTables.id, reservations.tableId))
    .where(
      and(
        branchEqLex(reservations.branchId, branchId),
        sql`${reservations.reservationDate} >= ${today}`,
        sql`${reservations.status} IN ('PENDING','CONFIRMED','ARRIVED','LATE')`
      )
    )
    .orderBy(asc(reservations.reservationDate), asc(reservations.startTime))
    .all();
  sendSuccess(res, {
    reservations: rows.map((r) =>
      serializeReservation(
        {
          id: r.id,
          branchId: r.branchId,
          guestName: r.guestName,
          phone: r.phone,
          email: r.email,
          customerId: r.customerId,
          reservationDate: r.reservationDate,
          startTime: r.startTime,
          durationMinutes: r.durationMinutes,
          partySize: r.partySize,
          tableId: r.tableId,
          floorId: r.floorId,
          status: r.status,
          specialRequests: r.specialRequests,
          orderId: r.orderId,
          isLateFlagged: r.isLateFlagged,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        },
        r.table_name,
        null
      )
    ),
  });
});

router.get("/customer/:customerId", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const customerId = Number.parseInt(req.params.customerId, 10);
  if (!Number.isInteger(customerId)) {
    sendError(res, 400, "INVALID_ID", "Invalid customer id.");
    return;
  }
  const db = getDb();
  const rows = db
    .select({
      id: reservations.id,
      branchId: reservations.branchId,
      guestName: reservations.guestName,
      phone: reservations.phone,
      email: reservations.email,
      customerId: reservations.customerId,
      reservationDate: reservations.reservationDate,
      startTime: reservations.startTime,
      durationMinutes: reservations.durationMinutes,
      partySize: reservations.partySize,
      tableId: reservations.tableId,
      floorId: reservations.floorId,
      status: reservations.status,
      specialRequests: reservations.specialRequests,
      orderId: reservations.orderId,
      isLateFlagged: reservations.isLateFlagged,
      createdBy: reservations.createdBy,
      createdAt: reservations.createdAt,
      updatedAt: reservations.updatedAt,
      table_name: restaurantTables.name,
    })
    .from(reservations)
    .leftJoin(restaurantTables, eq(restaurantTables.id, reservations.tableId))
    .where(
      and(
        branchEqLex(reservations.branchId, branchId),
        eq(reservations.customerId, customerId)
      )
    )
    .orderBy(desc(reservations.reservationDate), desc(reservations.startTime))
    .all();
  sendSuccess(res, {
    reservations: rows.map((r) =>
      serializeReservation(
        {
          id: r.id,
          branchId: r.branchId,
          guestName: r.guestName,
          phone: r.phone,
          email: r.email,
          customerId: r.customerId,
          reservationDate: r.reservationDate,
          startTime: r.startTime,
          durationMinutes: r.durationMinutes,
          partySize: r.partySize,
          tableId: r.tableId,
          floorId: r.floorId,
          status: r.status,
          specialRequests: r.specialRequests,
          orderId: r.orderId,
          isLateFlagged: r.isLateFlagged,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        },
        r.table_name,
        null
      )
    ),
  });
});

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const tz = getOutletTimezone(branchId);
  expirePastUpcomingBanquetBookings(getDb(), branchId, tz);
  const dateRaw = typeof req.query.date === "string" ? req.query.date.trim() : "";
  const date = YMD_RE.test(dateRaw) ? dateRaw : outletLocalDateString(tz);
  const statusRaw = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";

  const conditions = [
    branchEqLex(reservations.branchId, branchId),
    eq(reservations.reservationDate, date),
  ];
  if ((VALID_STATUSES as readonly string[]).includes(statusRaw)) {
    conditions.push(eq(reservations.status, statusRaw));
  }

  const db = getDb();
  const rows = db
    .select({
      id: reservations.id,
      branchId: reservations.branchId,
      guestName: reservations.guestName,
      phone: reservations.phone,
      email: reservations.email,
      customerId: reservations.customerId,
      reservationDate: reservations.reservationDate,
      startTime: reservations.startTime,
      durationMinutes: reservations.durationMinutes,
      partySize: reservations.partySize,
      tableId: reservations.tableId,
      floorId: reservations.floorId,
      status: reservations.status,
      specialRequests: reservations.specialRequests,
      orderId: reservations.orderId,
      isLateFlagged: reservations.isLateFlagged,
      createdBy: reservations.createdBy,
      createdAt: reservations.createdAt,
      updatedAt: reservations.updatedAt,
      table_name: restaurantTables.name,
    })
    .from(reservations)
    .leftJoin(restaurantTables, eq(restaurantTables.id, reservations.tableId))
    .where(and(...conditions))
    .orderBy(asc(reservations.startTime))
    .all();
  sendSuccess(res, {
    reservations: rows.map((r) =>
      serializeReservation(
        {
          id: r.id,
          branchId: r.branchId,
          guestName: r.guestName,
          phone: r.phone,
          email: r.email,
          customerId: r.customerId,
          reservationDate: r.reservationDate,
          startTime: r.startTime,
          durationMinutes: r.durationMinutes,
          partySize: r.partySize,
          tableId: r.tableId,
          floorId: r.floorId,
          status: r.status,
          specialRequests: r.specialRequests,
          orderId: r.orderId,
          isLateFlagged: r.isLateFlagged,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        },
        r.table_name,
        null
      )
    ),
    date,
  });
});

router.get("/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid reservation id.");
    return;
  }
  const detail = loadReservationWithJoin(branchId, id);
  if (!detail) {
    sendError(res, 404, "NOT_FOUND", "Reservation not found.");
    return;
  }
  sendSuccess(res, serializeReservation(detail.reservation, detail.table_name, detail.customer_name));
});

const validateAndPickTable = (
  branchId: string,
  tableId: number | null
): { ok: true; floorId: number | null } | { ok: false; message: string } => {
  if (tableId === null) return { ok: true, floorId: null };
  const db = getDb();
  const t = db
    .select()
    .from(restaurantTables)
    .where(and(eq(restaurantTables.id, tableId), branchEqLex(restaurantTables.branchId, branchId)))
    .get();
  if (!t || t.isActive !== 1) {
    return { ok: false, message: "Selected table is not available in this branch." };
  }
  return { ok: true, floorId: t.floorId ?? null };
};

const linkCustomerByPhone = (branchId: string, phone: string): number | null => {
  const norm = normalizePhoneDigits(phone);
  if (!norm) return null;
  const db = getDb();
  const c = db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.phone, norm), eq(customers.isActive, 1)))
    .get();
  return c?.id ?? null;
};

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_RESERVATIONS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const guestName = typeof body.guest_name === "string" ? body.guest_name.trim() : "";
  if (!guestName) {
    sendError(res, 400, "VALIDATION_ERROR", "Guest name is required.");
    return;
  }
  const phoneRaw = typeof body.phone === "string" ? body.phone : "";
  if (!isValidPhone(phoneRaw)) {
    sendError(res, 400, "VALIDATION_ERROR", PHONE_VALIDATION_MESSAGE);
    return;
  }
  const phone = normalizePhoneDigits(phoneRaw);
  const email = typeof body.email === "string" && body.email.trim() ? body.email.trim().toLowerCase() : null;
  const date = typeof body.reservation_date === "string" ? body.reservation_date.trim() : "";
  if (!YMD_RE.test(date)) {
    sendError(res, 400, "VALIDATION_ERROR", "reservation_date must be YYYY-MM-DD.");
    return;
  }
  const startTime = typeof body.start_time === "string" ? body.start_time.trim() : "";
  if (!HHMM_RE.test(startTime)) {
    sendError(res, 400, "VALIDATION_ERROR", "start_time must be HH:MM.");
    return;
  }
  const duration = Math.max(15, Math.floor(Number(body.duration_minutes ?? 60)));
  const partySize = Math.max(1, Math.floor(Number(body.party_size ?? 2)));
  const tableId =
    typeof body.table_id === "number" && Number.isInteger(body.table_id)
      ? body.table_id
      : typeof body.table_id === "string" && body.table_id.trim() !== ""
        ? (Number.parseInt(body.table_id, 10) || null)
        : null;
  const specialRequests = typeof body.special_requests === "string" ? body.special_requests.trim() || null : null;

  // Disallow past start time only when reservation_date is today.
  const tz = getOutletTimezone(branchId);
  const today = outletLocalDateString(tz);
  if (date < today) {
    sendError(res, 400, "VALIDATION_ERROR", "Cannot create reservations for past dates.");
    return;
  }
  if (date === today) {
    const nowLocal = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date());
    if (startTime < nowLocal) {
      sendError(res, 400, "VALIDATION_ERROR", "Start time cannot be in the past for today.");
      return;
    }
  }

  const t = validateAndPickTable(branchId, tableId);
  if (!t.ok) {
    sendError(res, 400, "VALIDATION_ERROR", t.message);
    return;
  }

  const startMins = minutesFromHHMM(startTime);
  const endMins = startMins + duration;
  if (tableId !== null && tableHasOverlap(branchId, tableId, date, startMins, endMins)) {
    sendError(
      res,
      409,
      "TABLE_OVERLAP",
      "This table is already reserved for an overlapping time window."
    );
    return;
  }

  const customerId = linkCustomerByPhone(branchId, phone);

  const db = getDb();
  const ins = db
    .insert(reservations)
    .values({
      branchId,
      guestName,
      phone,
      email,
      customerId,
      reservationDate: date,
      startTime,
      durationMinutes: duration,
      partySize,
      tableId,
      floorId: t.floorId,
      status: "PENDING",
      specialRequests,
      orderId: null,
      isLateFlagged: 0,
      createdBy: userId,
    })
    .returning()
    .get();
  if (!ins) {
    sendError(res, 500, "SERVER_ERROR", "Could not create reservation.");
    return;
  }

  insertAuditLog({
    userId,
    branchId,
    action: "RESERVATION_CREATED",
    entityType: "reservation",
    entityId: ins.id,
    oldValue: null,
    newValue: {
      guest_name: guestName,
      phone,
      reservation_date: date,
      start_time: startTime,
      duration_minutes: duration,
      party_size: partySize,
      table_id: tableId,
    },
  });

  const payload = {
    reservation_id: ins.id,
    table_id: tableId,
    date,
    start_time: startTime,
    guest_name: guestName,
  };
  emitToBranch(branchId, "RESERVATION_CREATED", payload);
  recordSyncEventFromRequest(req, "RESERVATION_CREATED", payload);

  const detail = loadReservationWithJoin(branchId, ins.id);
  sendSuccess(
    res,
    detail ? serializeReservation(detail.reservation, detail.table_name, detail.customer_name) : null
  );
});

router.put("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_RESERVATIONS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid reservation id.");
    return;
  }
  const db = getDb();
  const existing = db
    .select()
    .from(reservations)
    .where(and(eq(reservations.id, id), branchEqLex(reservations.branchId, branchId)))
    .get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Reservation not found.");
    return;
  }
  if (!["PENDING", "CONFIRMED", "LATE"].includes(existing.status)) {
    sendError(res, 400, "RESERVATION_LOCKED", "Only pending/confirmed reservations can be edited.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const patch: Partial<typeof reservations.$inferInsert> = { updatedAt: new Date().toISOString() };

  let nextDate = existing.reservationDate;
  let nextTime = existing.startTime;
  let nextDuration = existing.durationMinutes;
  let nextTableId: number | null = existing.tableId ?? null;
  let nextFloorId: number | null = existing.floorId ?? null;

  if (body.guest_name !== undefined) {
    const v = typeof body.guest_name === "string" ? body.guest_name.trim() : "";
    if (!v) {
      sendError(res, 400, "VALIDATION_ERROR", "Guest name cannot be empty.");
      return;
    }
    patch.guestName = v;
  }
  if (body.phone !== undefined) {
    const raw = typeof body.phone === "string" ? body.phone : "";
    if (!isValidPhone(raw)) {
      sendError(res, 400, "VALIDATION_ERROR", PHONE_VALIDATION_MESSAGE);
      return;
    }
    const v = normalizePhoneDigits(raw);
    patch.phone = v;
    patch.customerId = linkCustomerByPhone(branchId, v);
  }
  if (body.email !== undefined) {
    if (body.email === null || body.email === "") {
      patch.email = null;
    } else {
      patch.email = String(body.email).trim().toLowerCase() || null;
    }
  }
  if (body.reservation_date !== undefined) {
    const v = typeof body.reservation_date === "string" ? body.reservation_date.trim() : "";
    if (!YMD_RE.test(v)) {
      sendError(res, 400, "VALIDATION_ERROR", "reservation_date must be YYYY-MM-DD.");
      return;
    }
    patch.reservationDate = v;
    nextDate = v;
  }
  if (body.start_time !== undefined) {
    const v = typeof body.start_time === "string" ? body.start_time.trim() : "";
    if (!HHMM_RE.test(v)) {
      sendError(res, 400, "VALIDATION_ERROR", "start_time must be HH:MM.");
      return;
    }
    patch.startTime = v;
    nextTime = v;
  }
  if (body.duration_minutes !== undefined) {
    const v = Math.max(15, Math.floor(Number(body.duration_minutes)));
    if (!Number.isFinite(v) || v < 15) {
      sendError(res, 400, "VALIDATION_ERROR", "duration_minutes must be at least 15.");
      return;
    }
    patch.durationMinutes = v;
    nextDuration = v;
  }
  if (body.party_size !== undefined) {
    const v = Math.max(1, Math.floor(Number(body.party_size)));
    if (!Number.isFinite(v) || v < 1) {
      sendError(res, 400, "VALIDATION_ERROR", "party_size must be at least 1.");
      return;
    }
    patch.partySize = v;
  }
  if (body.table_id !== undefined) {
    if (body.table_id === null || body.table_id === "") {
      patch.tableId = null;
      patch.floorId = null;
      nextTableId = null;
      nextFloorId = null;
    } else {
      const tid = Number(body.table_id);
      if (!Number.isInteger(tid)) {
        sendError(res, 400, "VALIDATION_ERROR", "Invalid table_id.");
        return;
      }
      const r = validateAndPickTable(branchId, tid);
      if (!r.ok) {
        sendError(res, 400, "VALIDATION_ERROR", r.message);
        return;
      }
      patch.tableId = tid;
      patch.floorId = r.floorId;
      nextTableId = tid;
      nextFloorId = r.floorId;
    }
  }
  if (body.special_requests !== undefined) {
    patch.specialRequests = typeof body.special_requests === "string" ? body.special_requests.trim() || null : null;
  }

  // Re-validate table overlap if anything timing/table-related changed.
  if (
    nextTableId !== null &&
    (patch.reservationDate !== undefined ||
      patch.startTime !== undefined ||
      patch.durationMinutes !== undefined ||
      patch.tableId !== undefined)
  ) {
    const startMins = minutesFromHHMM(nextTime);
    const endMins = startMins + nextDuration;
    if (tableHasOverlap(branchId, nextTableId, nextDate, startMins, endMins, id)) {
      sendError(res, 409, "TABLE_OVERLAP", "This table is already reserved for an overlapping time window.");
      return;
    }
  }

  void nextFloorId;
  db.update(reservations).set(patch).where(eq(reservations.id, id)).run();

  insertAuditLog({
    userId,
    branchId,
    action: "RESERVATION_UPDATED",
    entityType: "reservation",
    entityId: id,
    oldValue: {
      guest_name: existing.guestName,
      reservation_date: existing.reservationDate,
      start_time: existing.startTime,
      table_id: existing.tableId,
      status: existing.status,
    },
    newValue: { ...patch },
  });

  const detail = loadReservationWithJoin(branchId, id);
  const payload = {
    reservation_id: id,
    table_id: nextTableId,
    status: existing.status,
    is_late_flagged: existing.isLateFlagged === 1,
  };
  emitToBranch(branchId, "RESERVATION_UPDATED", payload);
  recordSyncEventFromRequest(req, "RESERVATION_UPDATED", payload);

  sendSuccess(
    res,
    detail ? serializeReservation(detail.reservation, detail.table_name, detail.customer_name) : null
  );
});

router.put("/:id/status", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_RESERVATIONS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid reservation id.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const targetRaw = typeof body.status === "string" ? body.status.trim().toUpperCase() : "";
  if (!(VALID_STATUSES as readonly string[]).includes(targetRaw)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid status.");
    return;
  }
  const target = targetRaw as ResStatus;

  const db = getDb();
  const existing = db
    .select()
    .from(reservations)
    .where(and(eq(reservations.id, id), branchEqLex(reservations.branchId, branchId)))
    .get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Reservation not found.");
    return;
  }
  const current = existing.status as ResStatus;
  const allowed = ALLOWED_TRANSITIONS[current] ?? [];
  if (!allowed.includes(target)) {
    sendError(res, 400, "INVALID_TRANSITION", `Cannot transition from ${current} to ${target}.`);
    return;
  }

  const patch: Partial<typeof reservations.$inferInsert> = {
    status: target,
    updatedAt: new Date().toISOString(),
  };

  // LATE supports +15 / +30 minute extensions via additional_minutes.
  if (target === "LATE") {
    const add = Math.max(0, Math.floor(Number(body.additional_minutes ?? 0)));
    if (add > 0) {
      patch.durationMinutes = existing.durationMinutes + add;
    }
    patch.isLateFlagged = 1;
  }

  db.update(reservations).set(patch).where(eq(reservations.id, id)).run();

  let auditAction = "RESERVATION_UPDATED";
  if (target === "CANCELLED") auditAction = "RESERVATION_CANCELLED";
  else if (target === "NO_SHOW") auditAction = "RESERVATION_NO_SHOW";
  else if (target === "COMPLETED") auditAction = "RESERVATION_COMPLETED";

  insertAuditLog({
    userId,
    branchId,
    action: auditAction,
    entityType: "reservation",
    entityId: id,
    oldValue: { status: current, is_late_flagged: existing.isLateFlagged === 1 },
    newValue: { status: target, is_late_flagged: patch.isLateFlagged === 1 },
  });

  const wasCancelled = target === "CANCELLED";
  const payload = {
    reservation_id: id,
    table_id: existing.tableId,
    status: target,
    is_late_flagged: patch.isLateFlagged === 1,
  };
  if (wasCancelled) {
    emitToBranch(branchId, "RESERVATION_CANCELLED", { reservation_id: id, table_id: existing.tableId });
    recordSyncEventFromRequest(req, "RESERVATION_CANCELLED", { reservation_id: id, table_id: existing.tableId });
  } else if (target === "NO_SHOW") {
    emitToBranch(branchId, "RESERVATION_NO_SHOW", payload);
    recordSyncEventFromRequest(req, "RESERVATION_NO_SHOW", payload);
  } else {
    emitToBranch(branchId, "RESERVATION_UPDATED", payload);
    recordSyncEventFromRequest(req, "RESERVATION_UPDATED", payload);
  }

  const detail = loadReservationWithJoin(branchId, id);
  sendSuccess(
    res,
    detail ? serializeReservation(detail.reservation, detail.table_name, detail.customer_name) : null
  );
});

/** Start an order from a reservation. Creates a DINE_IN order linked back via order_id. */
router.post("/:id/start-order", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_RESERVATIONS")) return;
  if (!checkPermission(req, res, "CAN_CREATE_ORDER")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid reservation id.");
    return;
  }
  const db = getDb();
  const existing = db
    .select()
    .from(reservations)
    .where(and(eq(reservations.id, id), branchEqLex(reservations.branchId, branchId)))
    .get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Reservation not found.");
    return;
  }
  if (existing.orderId !== null && existing.orderId !== undefined) {
    sendError(res, 400, "ORDER_EXISTS", "Reservation already has an order linked.");
    return;
  }
  if (!existing.tableId) {
    sendError(res, 400, "TABLE_REQUIRED", "Cannot start an order without a table assignment.");
    return;
  }
  const t = db.select().from(restaurantTables).where(eq(restaurantTables.id, existing.tableId)).get();
  if (!t || t.isActive !== 1) {
    sendError(res, 400, "INVALID_TABLE", "Reserved table is not available.");
    return;
  }
  const tz = getOutletTimezone(branchId);
  const serviceDate = outletLocalDateString(tz);
  const cfg = db
    .select({ taxCalcMode: outletConfig.taxCalcMode })
    .from(outletConfig)
    .where(branchEqLex(outletConfig.branchId, branchId))
    .get();
  const taxCalcMode = cfg?.taxCalcMode ?? "ON_DISCOUNTED";

  try {
    const { orderRow } = db.transaction((tx) => {
      const insertedOrder = tx
        .insert(orders)
        .values({
          orderType: "DINE_IN",
          status: "PENDING",
          tableId: existing.tableId,
          customerId: existing.customerId ?? null,
          customerName: existing.guestName,
          customerPhone: existing.phone,
          customFieldValues: null,
          deliveryAddress: null,
          deliveryPerson: null,
          tokenNumber: null,
          createdBy: userId,
          taxCalcModeSnapshot: taxCalcMode,
          branchId,
          serviceDate,
        })
        .returning()
        .get();
      if (!insertedOrder) throw new Error("ORDER_INSERT_FAILED");
      tx.update(reservations)
        .set({
          orderId: insertedOrder.id,
          status: "ARRIVED",
          updatedAt: new Date().toISOString(),
        })
        .where(eq(reservations.id, id))
        .run();
      return { orderRow: insertedOrder };
    });

    insertAuditLog({
      userId,
      branchId,
      action: "RESERVATION_UPDATED",
      entityType: "reservation",
      entityId: id,
      oldValue: { status: existing.status, order_id: null },
      newValue: { status: "ARRIVED", order_id: orderRow.id },
    });

    const updPayload = {
      reservation_id: id,
      table_id: existing.tableId,
      status: "ARRIVED",
      is_late_flagged: existing.isLateFlagged === 1,
      order_id: orderRow.id,
    };
    emitToBranch(branchId, "RESERVATION_UPDATED", updPayload);
    emitToBranch(branchId, "ORDER_CREATED", { order_id: orderRow.id, order_type: "DINE_IN", table_id: existing.tableId });
    recordSyncEventFromRequest(req, "RESERVATION_UPDATED", updPayload);
    recordSyncEventFromRequest(req, "ORDER_CREATED", { order_id: orderRow.id });

    const detail = loadReservationWithJoin(branchId, id);
    sendSuccess(res, {
      reservation: detail
        ? serializeReservation(detail.reservation, detail.table_name, detail.customer_name)
        : null,
      order_id: orderRow.id,
    });
  } catch (e) {
    console.error("[reservations/start-order]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not start order from reservation.");
  }
});

void floors;

export const reservationsRouter = router;
