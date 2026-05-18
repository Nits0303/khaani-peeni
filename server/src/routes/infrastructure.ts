import type { Request } from "express";
import { Router } from "express";
import { and, asc, count, eq, exists, inArray, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  banquets,
  banquetBookings,
  floors,
  kitchenConfig,
  kitchens,
  items,
  mergedTableMembers,
  mergedTables,
  orders,
  outletConfig,
  restaurantTables,
  sections,
} from "../db/schema";
import { orderHasPersistedLines } from "../lib/order-has-persisted-lines";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { getConnectivitySnapshot } from "../lib/connectivity-state";
import { emitInfrastructureUpdated } from "../lib/order-events";
import { orderTotalsSummary } from "../lib/order-totals";
import { outletLocalDateString } from "../lib/outlet-time";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { MAIN_FLOOR_NAME } from "../lib/main-floor";

const router = Router();

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const tableCanvasStatus = (
  tableActive: boolean,
  mergeMemberTableIds: Set<number>,
  tableId: number,
  orderSummaries: { id: number; status: string; hasLines: boolean }[]
): "locked" | "merged" | "available" | "occupied" | "billing" => {
  if (!tableActive) {
    return "locked";
  }
  if (mergeMemberTableIds.has(tableId)) {
    return "merged";
  }
  const relevant = orderSummaries.filter(
    (o) => o.hasLines && ["PENDING", "IN_PROCESS", "COMPLETED"].includes(o.status)
  );
  if (relevant.length === 0) {
    return "available";
  }
  const hasKitchen = relevant.some((o) => o.status === "PENDING" || o.status === "IN_PROCESS");
  if (hasKitchen) {
    return "occupied";
  }
  if (relevant.every((o) => o.status === "COMPLETED")) {
    return "billing";
  }
  return "occupied";
};

const SECTION_MIN = 200;

const rectsOverlap = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

const tableDefaultsForShape = (
  shapeRaw: unknown
): { shape: "square" | "rectangle" | "circle"; width: number; height: number; seatCount: number } => {
  const s = typeof shapeRaw === "string" ? shapeRaw : "square";
  if (s === "rectangle") {
    return { shape: "rectangle", width: 200, height: 100, seatCount: 6 };
  }
  if (s === "circle") {
    return { shape: "circle", width: 110, height: 110, seatCount: 4 };
  }
  return { shape: "square", width: 120, height: 120, seatCount: 4 };
};

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

const nextTableName = (db: ReturnType<typeof getDb>): string => {
  const names = db
    .select({ name: restaurantTables.name })
    .from(restaurantTables)
    .all()
    .map((r) => r.name);
  const used = new Set<number>();
  for (const n of names) {
    const m = /^Table\s+(\d+)$/i.exec(n.trim());
    if (m) {
      used.add(Number.parseInt(m[1]!, 10));
    }
  }
  let i = 1;
  while (used.has(i)) {
    i += 1;
  }
  return `Table ${i}`;
};

/** Readable by any authenticated session (Infrastructure + Orders canvases). */
router.get("/layout", (req, res) => {
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const includeInactive =
    req.query.include_inactive === "1" ||
    req.query.include_inactive === "true" ||
    req.query.include_inactive === "yes";
  const db = getDb();
  const outlet = db.select().from(outletConfig).limit(1).get();
  const serviceDate = outletLocalDateString(outlet?.timezone || "UTC");
  let floorRows = db
    .select()
    .from(floors)
    .where(eq(floors.branchId, branchId))
    .orderBy(asc(floors.sortOrder), asc(floors.id))
    .all();
  if (floorRows.length === 0) {
    const now = new Date().toISOString();
    const createdFloor = db
      .insert(floors)
      .values({
        branchId,
        name: MAIN_FLOOR_NAME,
        isDefault: 1,
        sortOrder: 0,
        isActive: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    if (createdFloor) {
      db
        .insert(sections)
        .values({
          branchId,
          floorId: createdFloor.id,
          name: "General",
          canvasX: 0,
          canvasY: 0,
          canvasWidth: 8000,
          canvasHeight: 6000,
          sortOrder: 0,
          isActive: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      const hasKitchen = db
        .select({ id: kitchens.id })
        .from(kitchens)
        .where(eq(kitchens.branchId, branchId))
        .limit(1)
        .get();
      if (!hasKitchen) {
        const cfgRow = db.select().from(kitchenConfig).where(eq(kitchenConfig.branchId, branchId)).get();
        if (!cfgRow) {
          db.insert(kitchenConfig).values({ branchId, routingMode: "SINGULAR" }).run();
        }
        db.insert(kitchens)
          .values({
            branchId,
            name: "Main Kitchen",
            floorId: createdFloor.id,
            isActive: 1,
            isMain: 1,
            deactivatedByModeSwitch: 0,
          })
          .run();
      }
      floorRows = [createdFloor];
    }
  }

  const activeOrders = db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.branchId, branchId),
        eq(orders.serviceDate, serviceDate),
        inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED"])
      )
    )
    .all();

  const tableIdToOrders = new Map<number, typeof activeOrders>();
  for (const o of activeOrders) {
    if (o.tableId === null) {
      continue;
    }
    const list = tableIdToOrders.get(o.tableId) ?? [];
    list.push(o);
    tableIdToOrders.set(o.tableId, list);
  }

  const mergeRows = db
    .select({
      id: mergedTables.id,
      anchorTableId: mergedTables.anchorTableId,
    })
    .from(mergedTables)
    .innerJoin(orders, eq(orders.id, mergedTables.orderId))
    .where(and(eq(mergedTables.isActive, 1), eq(orders.branchId, branchId)))
    .all();
  const mergeMemberTableIds = new Set<number>();
  const mergeByTable = new Map<number, { merge_id: number; anchor_table_id: number; table_ids: number[] }>();
  for (const m of mergeRows) {
    const members = db
      .select({ tableId: mergedTableMembers.tableId })
      .from(mergedTableMembers)
      .where(eq(mergedTableMembers.mergeId, m.id))
      .all();
    const tids = members.map((x) => x.tableId);
    for (const tid of tids) {
      mergeMemberTableIds.add(tid);
      mergeByTable.set(tid, { merge_id: m.id, anchor_table_id: m.anchorTableId, table_ids: tids });
    }
  }

  const totalOrdersCount = Number(
    db.select({ c: count() }).from(orders).where(eq(orders.branchId, branchId)).get()?.c ?? 0
  );
  const totalTablesCount = Number(
    db.select({ c: count() }).from(restaurantTables).where(eq(restaurantTables.branchId, branchId)).get()?.c ?? 0
  );
  // Active-status orders that are tied to a real table or a banquet booking on this
  // branch. We then filter to those that have persisted lines — empty PENDING orders
  // (created but never had items committed) are invisible in the canvas/orders UI, so
  // they shouldn't keep layout editing locked. This mirrors the canvas's own
  // `orderHasPersistedLines` check.
  const candidateBlockingOrders =
    totalTablesCount === 0
      ? []
      : db
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED"]),
              eq(orders.serviceDate, serviceDate),
              or(
                exists(
                  db
                    .select({ id: restaurantTables.id })
                    .from(restaurantTables)
                    .where(
                      and(
                        eq(restaurantTables.id, orders.tableId),
                        eq(restaurantTables.branchId, branchId),
                        eq(restaurantTables.isActive, 1)
                      )
                    )
                ),
                exists(
                  db
                    .select({ id: banquetBookings.id })
                    .from(banquetBookings)
                    .where(
                      and(
                        eq(banquetBookings.id, orders.banquetBookingId),
                        eq(banquetBookings.branchId, branchId),
                        inArray(banquetBookings.status, ["upcoming", "active"])
                      )
                    )
                )
              )
            )
          )
          .all();
  const blockingOrders = candidateBlockingOrders.filter((o) => orderHasPersistedLines(db, o.id));
  const layoutBlockCount = blockingOrders.length;
  // Temporary debug log for edit-mode blocker validation.
  console.info("[infra/edit-block-check]", {
    total_orders_count: totalOrdersCount,
    filtered_active_orders_count: layoutBlockCount,
    blocking_order_ids: blockingOrders.map((o) => o.id),
  });
  const online = getConnectivitySnapshot().mode === "ONLINE";

  const floorsOut = floorRows.map((f) => {
    const sectionRows = db
      .select()
      .from(sections)
      .where(and(eq(sections.floorId, f.id), eq(sections.branchId, branchId)))
      .orderBy(asc(sections.sortOrder), asc(sections.id))
      .all();

    const sectionsOut = sectionRows.map((s) => {
      const tableConds = [eq(restaurantTables.sectionId, s.id), eq(restaurantTables.branchId, branchId)];
      if (!includeInactive) {
        tableConds.push(eq(restaurantTables.isActive, 1));
      }
      const tableRows = db
        .select()
        .from(restaurantTables)
        .where(and(...tableConds))
        .orderBy(asc(restaurantTables.id))
        .all();
      const banquetConds = [eq(banquets.sectionId, s.id), eq(banquets.branchId, branchId)];
      if (!includeInactive) {
        banquetConds.push(eq(banquets.isActive, 1));
      }
      const banquetRows = db
        .select()
        .from(banquets)
        .where(and(...banquetConds))
        .orderBy(asc(banquets.id))
        .all();

      const tablesOut = tableRows.map((t) => {
        const olist = tableIdToOrders.get(t.id) ?? [];
        const summaries = olist.map((o) => ({
          id: o.id,
          status: o.status,
          hasLines: orderHasPersistedLines(db, o.id),
        }));
        const canvasStatus = tableCanvasStatus(Boolean(t.isActive), mergeMemberTableIds, t.id, summaries);
        const mergeInfo = mergeByTable.get(t.id);
        return {
          id: t.id,
          section_id: s.id,
          name: t.name,
          canvas_x: t.canvasX,
          canvas_y: t.canvasY,
          canvas_width: t.canvasWidth,
          canvas_height: t.canvasHeight,
          shape: t.shape,
          seat_count: t.seatCount,
          seats_legacy: t.seats,
          is_active: Boolean(t.isActive),
          canvas_status: canvasStatus,
          merge: mergeInfo ?? null,
        };
      });

      const banquetsOut = banquetRows.map((b) => {
        const activeB = db
          .select()
          .from(banquetBookings)
          .where(
            and(
              eq(banquetBookings.banquetId, b.id),
              eq(banquetBookings.branchId, branchId),
              eq(banquetBookings.status, "active")
            )
          )
          .get();
        const upcomingB =
          activeB ??
          db
            .select()
            .from(banquetBookings)
            .where(
              and(
                eq(banquetBookings.banquetId, b.id),
                eq(banquetBookings.branchId, branchId),
                eq(banquetBookings.status, "upcoming")
              )
            )
            .orderBy(asc(banquetBookings.startTime))
            .get();
        const booking = activeB ?? upcomingB;
        return {
          id: b.id,
          section_id: s.id,
          name: b.name,
          capacity: b.capacity,
          canvas_x: b.canvasX,
          canvas_y: b.canvasY,
          canvas_width: b.canvasWidth,
          canvas_height: b.canvasHeight,
          is_active: Boolean(b.isActive),
          status: b.status,
          active_booking: booking
            ? {
                id: booking.id,
                status: booking.status,
                start_time: booking.startTime,
                end_time: booking.endTime,
                customer_name: booking.customerName,
              }
            : null,
        };
      });

      return {
        id: s.id,
        floor_id: f.id,
        name: s.name,
        canvas_x: s.canvasX,
        canvas_y: s.canvasY,
        canvas_width: s.canvasWidth,
        canvas_height: s.canvasHeight,
        color: s.color,
        sort_order: s.sortOrder,
        is_active: Boolean(s.isActive),
        tables: tablesOut,
        banquets: banquetsOut,
      };
    });

    return {
      id: f.id,
      name: f.name,
      is_default: (f.isDefault ?? 0) === 1,
      sort_order: f.sortOrder,
      is_active: Boolean(f.isActive),
      saved_zoom: f.savedZoom ?? null,
      saved_pan_x: f.savedPanX ?? null,
      saved_pan_y: f.savedPanY ?? null,
      sections: sectionsOut,
    };
  });

  sendSuccess(res, {
    floors: floorsOut,
    layout_edit: {
      online,
      active_orders_count: layoutBlockCount,
      can_save_layout: online && layoutBlockCount === 0,
    },
  });
});

type SavePayload = {
  floors?: {
    id: number;
    name?: string;
    sort_order?: number;
    saved_zoom?: number | null;
    saved_pan_x?: number | null;
    saved_pan_y?: number | null;
    sections?: {
      id: number;
      name?: string;
      canvas_x?: number;
      canvas_y?: number;
      canvas_width?: number;
      canvas_height?: number;
      tables?: {
        id: number;
        canvas_x?: number;
        canvas_y?: number;
        canvas_width?: number;
        canvas_height?: number;
        shape?: string;
        seat_count?: number;
        name?: string;
      }[];
      banquets?: {
        id: number;
        canvas_x?: number;
        canvas_y?: number;
        canvas_width?: number;
        canvas_height?: number;
        name?: string;
      }[];
    }[];
  }[];
};

router.post("/save-layout", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  if (getConnectivitySnapshot().mode !== "ONLINE") {
    sendError(res, 503, "OFFLINE", "Layout save requires an internet connection.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const db = getDb();
  const totalTables = Number(
    db.select({ c: count() }).from(restaurantTables).where(eq(restaurantTables.branchId, branchId)).get()?.c ?? 0
  );
  const saveBlockCount =
    totalTables === 0
      ? 0
      : Number(
          db
            .select({ c: count() })
            .from(orders)
            .where(
              and(
                inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED"]),
                eq(orders.branchId, branchId),
                or(
                  exists(
                    db
                      .select({ id: restaurantTables.id })
                      .from(restaurantTables)
                      .where(
                        and(
                          eq(restaurantTables.id, orders.tableId),
                          eq(restaurantTables.branchId, branchId),
                          eq(restaurantTables.isActive, 1)
                        )
                      )
                  ),
                  exists(
                    db
                      .select({ id: banquetBookings.id })
                      .from(banquetBookings)
                      .where(
                        and(
                          eq(banquetBookings.id, orders.banquetBookingId),
                          eq(banquetBookings.branchId, branchId),
                          inArray(banquetBookings.status, ["upcoming", "active"])
                        )
                      )
                  )
                )
              )
            )
            .get()?.c ?? 0
        );
  if (saveBlockCount > 0) {
    sendError(res, 400, "ACTIVE_ORDERS", "Complete or cancel active orders before saving layout.");
    return;
  }

  const body = req.body as SavePayload;
  const payloadFloors = body?.floors;
  if (!Array.isArray(payloadFloors)) {
    sendError(res, 400, "INVALID_BODY", "floors array required.");
    return;
  }

  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }

  const now = new Date().toISOString();

  for (const f of payloadFloors) {
    if (!Number.isInteger(f.id)) {
      continue;
    }
    const hasZ = f.saved_zoom !== undefined && f.saved_zoom !== null;
    const hasPx = f.saved_pan_x !== undefined && f.saved_pan_x !== null;
    const hasPy = f.saved_pan_y !== undefined && f.saved_pan_y !== null;
    if (hasZ || hasPx || hasPy) {
      if (!hasZ || !hasPx || !hasPy) {
        sendError(res, 400, "INVALID_VIEWPORT", "Viewport values are out of range.");
        return;
      }
      const zoom = Number(f.saved_zoom);
      const panX = Number(f.saved_pan_x);
      const panY = Number(f.saved_pan_y);
      if (!Number.isFinite(zoom) || !Number.isFinite(panX) || !Number.isFinite(panY)) {
        sendError(res, 400, "INVALID_VIEWPORT", "Viewport values are out of range.");
        return;
      }
      if (zoom < 0.1 || zoom > 2.0) {
        sendError(res, 400, "INVALID_VIEWPORT", "Viewport values are out of range.");
        return;
      }
    }
  }

  for (const f of payloadFloors) {
    if (!Number.isInteger(f.id)) {
      continue;
    }
    const pre = db.select().from(floors).where(eq(floors.id, f.id)).get();
    if (!pre || pre.branchId !== branchId) {
      continue;
    }
    const isDefaultFloor = (pre.isDefault ?? 0) === 1;
    if (typeof f.name === "string" && f.name.trim()) {
      const trimmed = f.name.trim();
      if (isDefaultFloor && trimmed !== MAIN_FLOOR_NAME) {
        sendError(res, 400, "FLOOR_NAME_LOCKED", "The default floor name cannot be changed.");
        return;
      }
      if (!isDefaultFloor && trimmed === MAIN_FLOOR_NAME) {
        sendError(
          res,
          400,
          "RESERVED_FLOOR_NAME",
          `"${MAIN_FLOOR_NAME}" is reserved for the default floor.`
        );
        return;
      }
    }
  }

  try {
    db.transaction((tx) => {
      for (const f of payloadFloors) {
        if (!Number.isInteger(f.id)) {
          continue;
        }
        const floorRow = tx.select().from(floors).where(eq(floors.id, f.id)).get();
        if (!floorRow || floorRow.branchId !== branchId) {
          continue;
        }
        if (typeof f.name === "string" && f.name.trim()) {
          tx.update(floors).set({ name: f.name.trim(), updatedAt: now }).where(eq(floors.id, f.id)).run();
        }
        if (typeof f.sort_order === "number" && Number.isFinite(f.sort_order)) {
          tx.update(floors).set({ sortOrder: Math.trunc(f.sort_order), updatedAt: now }).where(eq(floors.id, f.id)).run();
        }
        const hasViewport =
          f.saved_zoom !== undefined &&
          f.saved_zoom !== null &&
          f.saved_pan_x !== undefined &&
          f.saved_pan_x !== null &&
          f.saved_pan_y !== undefined &&
          f.saved_pan_y !== null;
        if (hasViewport) {
          tx.update(floors)
            .set({
              savedZoom: Number(f.saved_zoom),
              savedPanX: Number(f.saved_pan_x),
              savedPanY: Number(f.saved_pan_y),
              updatedAt: now,
            })
            .where(eq(floors.id, f.id))
            .run();
        }
        const secList = f.sections;
        if (!Array.isArray(secList)) {
          continue;
        }
        for (const s of secList) {
          if (!Number.isInteger(s.id)) {
            continue;
          }
          const secRow = tx.select().from(sections).where(eq(sections.id, s.id)).get();
          if (!secRow || secRow.floorId !== f.id || secRow.branchId !== branchId) {
            continue;
          }
          const patch: Partial<typeof sections.$inferInsert> = { updatedAt: now };
          if (typeof s.name === "string" && s.name.trim()) {
            patch.name = s.name.trim();
          }
          if (typeof s.canvas_x === "number") {
            patch.canvasX = s.canvas_x;
          }
          if (typeof s.canvas_y === "number") {
            patch.canvasY = s.canvas_y;
          }
          if (typeof s.canvas_width === "number") {
            patch.canvasWidth = s.canvas_width;
          }
          if (typeof s.canvas_height === "number") {
            patch.canvasHeight = s.canvas_height;
          }
          if (Object.keys(patch).length > 1) {
            tx.update(sections).set(patch).where(eq(sections.id, s.id)).run();
          }
          for (const t of s.tables ?? []) {
            if (!Number.isInteger(t.id)) {
              continue;
            }
            const tr = tx.select().from(restaurantTables).where(eq(restaurantTables.id, t.id)).get();
            if (!tr || tr.sectionId !== s.id || tr.branchId !== branchId) {
              continue;
            }
            const tp: Partial<typeof restaurantTables.$inferInsert> = {};
            if (typeof t.canvas_x === "number") {
              tp.canvasX = t.canvas_x;
            }
            if (typeof t.canvas_y === "number") {
              tp.canvasY = t.canvas_y;
            }
            if (typeof t.canvas_width === "number") {
              tp.canvasWidth = t.canvas_width;
            }
            if (typeof t.canvas_height === "number") {
              tp.canvasHeight = t.canvas_height;
            }
            if (typeof t.shape === "string" && ["square", "circle", "rectangle"].includes(t.shape)) {
              tp.shape = t.shape;
            }
            if (typeof t.seat_count === "number" && Number.isInteger(t.seat_count)) {
              tp.seatCount = t.seat_count;
              tp.seats = t.seat_count;
            }
            if (typeof t.name === "string" && t.name.trim()) {
              tp.name = t.name.trim();
            }
            if (Object.keys(tp).length > 0) {
              tx.update(restaurantTables).set(tp).where(eq(restaurantTables.id, t.id)).run();
            }
          }
          for (const b of s.banquets ?? []) {
            if (!Number.isInteger(b.id)) {
              continue;
            }
            const br = tx.select().from(banquets).where(eq(banquets.id, b.id)).get();
            if (!br || br.sectionId !== s.id || br.branchId !== branchId) {
              continue;
            }
            const bp: Partial<typeof banquets.$inferInsert> = { updatedAt: now };
            if (typeof b.canvas_x === "number") {
              bp.canvasX = b.canvas_x;
            }
            if (typeof b.canvas_y === "number") {
              bp.canvasY = b.canvas_y;
            }
            if (typeof b.canvas_width === "number") {
              bp.canvasWidth = b.canvas_width;
            }
            if (typeof b.canvas_height === "number") {
              bp.canvasHeight = b.canvas_height;
            }
            if (typeof b.name === "string" && b.name.trim()) {
              bp.name = b.name.trim();
            }
            tx.update(banquets).set(bp).where(eq(banquets.id, b.id)).run();
          }
        }
      }
    });
  } catch (e) {
    console.error("[infrastructure/save-layout]", e);
    sendError(res, 500, "SAVE_FAILED", "Could not save layout.");
    return;
  }

  insertAuditLog({
    userId,
    action: "LAYOUT_SAVED",
    entityType: "infrastructure",
    entityId: 0,
    oldValue: null,
    newValue: { floors: payloadFloors.length },
  });
  recordSyncEventFromRequest(req, "INFRASTRUCTURE_UPDATED", { source: "save_layout" });
  emitInfrastructureUpdated({ branch_id: branchId });

  sendSuccess(res, { ok: true });
});

router.post("/floors", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name) {
    sendError(res, 400, "VALIDATION_ERROR", "Floor name is required.");
    return;
  }
  if (name === MAIN_FLOOR_NAME) {
    sendError(
      res,
      400,
      "RESERVED_FLOOR_NAME",
      `"${MAIN_FLOOR_NAME}" is reserved for the default floor.`
    );
    return;
  }
  const db = getDb();
  const maxSort =
    db
      .select({ m: sql<number>`coalesce(max(${floors.sortOrder}), -1)` })
      .from(floors)
      .where(eq(floors.branchId, branchId))
      .get()?.m ?? -1;
  const now = new Date().toISOString();
  const ins = db
    .insert(floors)
    .values({ name, branchId, isDefault: 0, sortOrder: maxSort + 1, isActive: 1, createdAt: now, updatedAt: now })
    .returning()
    .get();
  if (!ins) {
    sendError(res, 500, "INSERT_FAILED", "Could not create floor.");
    return;
  }
  const sec = db
    .insert(sections)
    .values({
      floorId: ins.id,
      branchId,
      name: "General",
      canvasX: 0,
      canvasY: 0,
      canvasWidth: 8000,
      canvasHeight: 6000,
      sortOrder: 0,
      isActive: 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  insertAuditLog({
    userId,
    action: "FLOOR_CREATED",
    entityType: "floor",
    entityId: ins.id,
    oldValue: null,
    newValue: { name: ins.name, default_section_id: sec?.id },
  });
  emitInfrastructureUpdated({});
  sendSuccess(res, { floor: { id: ins.id, name: ins.name, sort_order: ins.sortOrder }, default_section: sec });
});

router.put("/floors/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid floor id.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name) {
    sendError(res, 400, "VALIDATION_ERROR", "Floor name is required.");
    return;
  }
  const db = getDb();
  const cur = db.select().from(floors).where(and(eq(floors.id, id), eq(floors.branchId, branchId))).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Floor not found.");
    return;
  }
  const isDefaultFloor = (cur.isDefault ?? 0) === 1;
  if (isDefaultFloor && name !== MAIN_FLOOR_NAME) {
    sendError(res, 400, "FLOOR_NAME_LOCKED", "The default floor name cannot be changed.");
    return;
  }
  if (!isDefaultFloor && name === MAIN_FLOOR_NAME) {
    sendError(
      res,
      400,
      "RESERVED_FLOOR_NAME",
      `"${MAIN_FLOOR_NAME}" is reserved for the default floor.`
    );
    return;
  }
  const now = new Date().toISOString();
  db.update(floors).set({ name, updatedAt: now }).where(eq(floors.id, id)).run();
  insertAuditLog({
    userId,
    action: "FLOOR_RENAMED",
    entityType: "floor",
    entityId: id,
    oldValue: { name: cur.name },
    newValue: { name },
  });
  sendSuccess(res, { id, name });
});

router.delete("/floors/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid floor id.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const db = getDb();
  const cur = db.select().from(floors).where(and(eq(floors.id, id), eq(floors.branchId, branchId))).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Floor not found.");
    return;
  }
  if ((cur.isDefault ?? 0) === 1) {
    sendError(res, 400, "DEFAULT_FLOOR_PROTECTED", "The default floor cannot be deleted.");
    return;
  }
  const totalFloors = Number(db.select({ c: count() }).from(floors).where(eq(floors.branchId, branchId)).get()?.c ?? 0);
  if (totalFloors <= 1) {
    sendError(res, 400, "LAST_FLOOR", "At least one floor must exist.");
    return;
  }
  const secCount = Number(
    db
      .select({ c: count() })
      .from(sections)
      .where(and(eq(sections.floorId, id), eq(sections.branchId, branchId)))
      .get()?.c ?? 0
  );
  const tblCount = Number(
    db
      .select({ c: count() })
      .from(restaurantTables)
      .where(and(eq(restaurantTables.floorId, id), eq(restaurantTables.branchId, branchId)))
      .get()?.c ?? 0
  );
  const bCount = Number(
    db
      .select({ c: count() })
      .from(banquets)
      .where(and(eq(banquets.floorId, id), eq(banquets.branchId, branchId)))
      .get()?.c ?? 0
  );
  if (secCount > 0 || tblCount > 0 || bCount > 0) {
    sendError(res, 400, "FLOOR_NOT_EMPTY", "Remove sections, tables, and banquets from this floor first.");
    return;
  }
  db.delete(floors).where(and(eq(floors.id, id), eq(floors.branchId, branchId))).run();
  insertAuditLog({
    userId,
    action: "FLOOR_DELETED",
    entityType: "floor",
    entityId: id,
    oldValue: cur ? { name: cur.name } : null,
    newValue: null,
  });
  sendSuccess(res, { ok: true });
});

/** Enable/disable a floor and cascade to its sections, tables, banquets, and kitchens. */
router.patch("/floors/:id/active", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid floor id.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const enable = body.is_active === true || body.is_active === 1 || body.is_active === "1";
  const disable = body.is_active === false || body.is_active === 0 || body.is_active === "0";
  if (!enable && !disable) {
    sendError(res, 400, "VALIDATION_ERROR", "is_active boolean required.");
    return;
  }
  const nextActive = enable ? 1 : 0;

  const db = getDb();
  const cur = db.select().from(floors).where(and(eq(floors.id, id), eq(floors.branchId, branchId))).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Floor not found.");
    return;
  }
  if ((cur.isDefault ?? 0) === 1 && nextActive === 0) {
    sendError(res, 400, "DEFAULT_FLOOR_PROTECTED", "The default floor cannot be disabled.");
    return;
  }
  if (cur.isActive === nextActive) {
    sendSuccess(res, { id, is_active: Boolean(nextActive) });
    return;
  }

  const outlet = db.select().from(outletConfig).limit(1).get();
  const serviceDate = outletLocalDateString(outlet?.timezone || "UTC");

  if (nextActive === 0) {
    const floorTableIds = db
      .select({ id: restaurantTables.id })
      .from(restaurantTables)
      .where(and(eq(restaurantTables.floorId, id), eq(restaurantTables.branchId, branchId)))
      .all()
      .map((r) => r.id);
    if (floorTableIds.length > 0) {
      const blocking = db
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.branchId, branchId),
            eq(orders.serviceDate, serviceDate),
            inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED"]),
            inArray(orders.tableId, floorTableIds)
          )
        )
        .all()
        .filter((o) => orderHasPersistedLines(db, o.id));
      if (blocking.length > 0) {
        sendError(
          res,
          400,
          "FLOOR_HAS_ACTIVE_ORDERS",
          "Cannot disable this floor while it has active orders. Complete or cancel those orders first."
        );
        return;
      }
    }
  }

  const now = new Date().toISOString();
  const kitchenRows = db
    .select()
    .from(kitchens)
    .where(and(eq(kitchens.floorId, id), eq(kitchens.branchId, branchId)))
    .all();

  try {
    db.transaction((tx) => {
      tx.update(floors).set({ isActive: nextActive, updatedAt: now }).where(eq(floors.id, id)).run();
      tx.update(sections)
        .set({ isActive: nextActive, updatedAt: now })
        .where(and(eq(sections.floorId, id), eq(sections.branchId, branchId)))
        .run();
      tx.update(restaurantTables)
        .set({ isActive: nextActive })
        .where(and(eq(restaurantTables.floorId, id), eq(restaurantTables.branchId, branchId)))
        .run();
      tx.update(banquets)
        .set({ isActive: nextActive, updatedAt: now })
        .where(and(eq(banquets.floorId, id), eq(banquets.branchId, branchId)))
        .run();

      for (const k of kitchenRows) {
        if (k.isMain === 1) {
          continue;
        }
        if (nextActive === 0) {
          if (k.isActive === 1) {
            tx.update(kitchens)
              .set({ isActive: 0, fallbackKitchenId: null, updatedAt: now })
              .where(and(eq(kitchens.id, k.id), eq(kitchens.branchId, branchId)))
              .run();
            tx.update(items)
              .set({ isActive: 0, deactivatedWithKitchen: 1, updatedAt: now })
              .where(and(eq(items.branchId, branchId), eq(items.kitchenId, k.id)))
              .run();
          }
        } else if (k.isActive === 0) {
          tx.update(kitchens)
            .set({ isActive: 1, updatedAt: now })
            .where(and(eq(kitchens.id, k.id), eq(kitchens.branchId, branchId)))
            .run();
          tx.update(items)
            .set({ isActive: 1, deactivatedWithKitchen: 0, updatedAt: now })
            .where(
              and(
                eq(items.branchId, branchId),
                eq(items.kitchenId, k.id),
                eq(items.deactivatedWithKitchen, 1)
              )
            )
            .run();
        }
      }
    });
  } catch (e) {
    console.error("[infrastructure/floors/active]", e);
    sendError(res, 500, "UPDATE_FAILED", "Could not update floor status.");
    return;
  }

  insertAuditLog({
    userId,
    action: nextActive === 1 ? "FLOOR_ENABLED" : "FLOOR_DISABLED",
    entityType: "floor",
    entityId: id,
    oldValue: { is_active: Boolean(cur.isActive) },
    newValue: { is_active: Boolean(nextActive) },
  });
  emitInfrastructureUpdated({});
  sendSuccess(res, { id, is_active: Boolean(nextActive) });
});

router.post("/sections", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const floorId = Number.parseInt(String(req.body?.floor_id ?? ""), 10);
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const cx = Number(req.body?.canvas_x);
  const cy = Number(req.body?.canvas_y);
  const cw = Number(req.body?.canvas_width);
  const ch = Number(req.body?.canvas_height);
  if (!Number.isInteger(floorId) || !name || !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cw) || !Number.isFinite(ch)) {
    sendError(res, 400, "VALIDATION_ERROR", "floor_id, name, and canvas bounds required.");
    return;
  }
  const db = getDb();
  const f = db.select().from(floors).where(and(eq(floors.id, floorId), eq(floors.branchId, branchId))).get();
  if (!f) {
    sendError(res, 404, "NOT_FOUND", "Floor not found.");
    return;
  }
  if (cw < SECTION_MIN || ch < SECTION_MIN) {
    sendError(res, 400, "SECTION_TOO_SMALL", `Section size must be at least ${SECTION_MIN}x${SECTION_MIN}.`);
    return;
  }
  if (cx < 0 || cy < 0 || cx + cw > 5000 || cy + ch > 5000) {
    sendError(res, 400, "OUT_OF_BOUNDS", "Section must stay within floor bounds.");
    return;
  }
  // Sections are logical groupings; allow overlap to avoid blocking legacy layouts with a default "General" section.
  const maxSort =
    db
      .select({ m: sql<number>`coalesce(max(${sections.sortOrder}), -1)` })
      .from(sections)
      .where(and(eq(sections.floorId, floorId), eq(sections.branchId, branchId)))
      .get()?.m ?? -1;
  const now = new Date().toISOString();
  const ins = db
    .insert(sections)
    .values({
      floorId,
      branchId,
      name,
      canvasX: cx,
      canvasY: cy,
      canvasWidth: cw,
      canvasHeight: ch,
      sortOrder: maxSort + 1,
      isActive: 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  if (!ins) {
    sendError(res, 500, "INSERT_FAILED", "Could not create section.");
    return;
  }
  insertAuditLog({
    userId,
    action: "SECTION_CREATED",
    entityType: "section",
    entityId: ins.id,
    oldValue: null,
    newValue: { floor_id: floorId, name },
  });
  sendSuccess(res, { section: ins });
});

router.post("/tables", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const floorId = Number.parseInt(String(req.body?.floor_id ?? ""), 10);
  const x = Number(req.body?.canvas_x);
  const y = Number(req.body?.canvas_y);
  const nameRaw = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const capacityRaw = Number(req.body?.capacity);
  const capacity = Number.isFinite(capacityRaw) ? Math.max(1, Math.trunc(capacityRaw)) : 50;
  if (!Number.isInteger(floorId) || !Number.isFinite(x) || !Number.isFinite(y)) {
    sendError(res, 400, "VALIDATION_ERROR", "floor_id, canvas_x, canvas_y are required.");
    return;
  }
  const db = getDb();
  const floor = db.select().from(floors).where(and(eq(floors.id, floorId), eq(floors.branchId, branchId))).get();
  if (!floor) {
    sendError(res, 404, "NOT_FOUND", "Floor not found.");
    return;
  }
  const floorSections = db
    .select()
    .from(sections)
    .where(and(eq(sections.floorId, floorId), eq(sections.branchId, branchId)))
    .orderBy(asc(sections.id))
    .all();
  const section = floorSections.find(
    (s) => x >= s.canvasX && y >= s.canvasY && x <= s.canvasX + s.canvasWidth && y <= s.canvasY + s.canvasHeight
  );
  if (!section) {
    sendError(res, 400, "OUTSIDE_SECTION", "Tables can only be created inside a section.");
    return;
  }
  const d = tableDefaultsForShape(req.body?.shape);
  const left = x - d.width / 2;
  const top = y - d.height / 2;
  if (
    left < section.canvasX ||
    top < section.canvasY ||
    left + d.width > section.canvasX + section.canvasWidth ||
    top + d.height > section.canvasY + section.canvasHeight
  ) {
    sendError(res, 400, "OUTSIDE_SECTION", "Table must be fully inside its section.");
    return;
  }
  const sameFloorTables = db
    .select()
    .from(restaurantTables)
    .where(and(eq(restaurantTables.floorId, floorId), eq(restaurantTables.branchId, branchId), eq(restaurantTables.isActive, 1)))
    .all();
  const sameFloorBanquets = db
    .select()
    .from(banquets)
    .where(and(eq(banquets.floorId, floorId), eq(banquets.branchId, branchId), eq(banquets.isActive, 1)))
    .all();
  const collisionWithTable = sameFloorTables.some((t) =>
    rectsOverlap(
      { x: left, y: top, w: d.width, h: d.height },
      { x: t.canvasX, y: t.canvasY, w: t.canvasWidth, h: t.canvasHeight }
    )
  );
  const collisionWithBanquet = sameFloorBanquets.some((b) =>
    rectsOverlap(
      { x: left, y: top, w: d.width, h: d.height },
      { x: b.canvasX, y: b.canvasY, w: b.canvasWidth, h: b.canvasHeight }
    )
  );
  if (collisionWithTable || collisionWithBanquet) {
    sendError(res, 400, "OVERLAP", "Table overlaps an existing table or banquet.");
    return;
  }
  const now = new Date().toISOString();
  const ins = db
    .insert(restaurantTables)
    .values({
      name: nextTableName(db),
      branchId,
      seats: d.seatCount,
      seatCount: d.seatCount,
      isActive: 1,
      floorId,
      sectionId: section.id,
      canvasX: left,
      canvasY: top,
      shape: d.shape,
      canvasWidth: d.width,
      canvasHeight: d.height,
      createdAt: now,
    })
    .returning()
    .get();
  if (!ins) {
    sendError(res, 500, "INSERT_FAILED", "Could not create table.");
    return;
  }
  insertAuditLog({
    userId,
    action: "TABLE_ADDED",
    entityType: "table",
    entityId: ins.id,
    oldValue: null,
    newValue: { floor_id: floorId, section_id: section.id, name: ins.name, shape: ins.shape, seat_count: ins.seatCount },
  });
  sendSuccess(res, { table: ins });
});

router.post("/banquets", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const floorId = Number.parseInt(String(req.body?.floor_id ?? ""), 10);
  const x = Number(req.body?.canvas_x);
  const y = Number(req.body?.canvas_y);
  const nameRaw = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const capacityRaw = Number(req.body?.capacity);
  const capacity = Number.isFinite(capacityRaw) ? Math.max(1, Math.trunc(capacityRaw)) : 50;
  if (!Number.isInteger(floorId) || !Number.isFinite(x) || !Number.isFinite(y)) {
    sendError(res, 400, "VALIDATION_ERROR", "floor_id, canvas_x, canvas_y are required.");
    return;
  }
  const db = getDb();
  const floor = db.select().from(floors).where(and(eq(floors.id, floorId), eq(floors.branchId, branchId))).get();
  if (!floor) {
    sendError(res, 404, "NOT_FOUND", "Floor not found.");
    return;
  }
  const floorSections = db
    .select()
    .from(sections)
    .where(and(eq(sections.floorId, floorId), eq(sections.branchId, branchId)))
    .orderBy(asc(sections.id))
    .all();
  let sectionsForPlacement = floorSections;
  if (sectionsForPlacement.length === 0) {
    // Keep banquet creation independent from manual section setup.
    const now = new Date().toISOString();
    const fallback = db
      .insert(sections)
      .values({
        floorId,
          branchId,
        name: "General",
        canvasX: 0,
        canvasY: 0,
        canvasWidth: 8000,
        canvasHeight: 6000,
        sortOrder: 0,
        createdAt: now,
      })
      .returning()
      .get();
    if (!fallback) {
      sendError(res, 500, "INSERT_FAILED", "Could not create fallback section for banquet.");
      return;
    }
    sectionsForPlacement = [fallback];
  }
  const containing = sectionsForPlacement.find(
    (s) => x >= s.canvasX && y >= s.canvasY && x <= s.canvasX + s.canvasWidth && y <= s.canvasY + s.canvasHeight
  );
  const nearest =
    containing ??
    sectionsForPlacement
      .map((s) => ({
        section: s,
        d:
          (x - (s.canvasX + s.canvasWidth / 2)) * (x - (s.canvasX + s.canvasWidth / 2)) +
          (y - (s.canvasY + s.canvasHeight / 2)) * (y - (s.canvasY + s.canvasHeight / 2)),
      }))
      .sort((a, b) => a.d - b.d)[0]!.section;
  const width = 280;
  const height = 200;
  const left = clamp(x - width / 2, 0, 8000 - width);
  const top = clamp(y - height / 2, 0, 6000 - height);
  const sameFloorTables = db
    .select()
    .from(restaurantTables)
    .where(and(eq(restaurantTables.floorId, floorId), eq(restaurantTables.branchId, branchId), eq(restaurantTables.isActive, 1)))
    .all();
  const sameFloorBanquets = db
    .select()
    .from(banquets)
    .where(and(eq(banquets.floorId, floorId), eq(banquets.branchId, branchId), eq(banquets.isActive, 1)))
    .all();
  const overlapTable = sameFloorTables.some((t) =>
    rectsOverlap(
      { x: left, y: top, w: width, h: height },
      { x: t.canvasX, y: t.canvasY, w: t.canvasWidth, h: t.canvasHeight }
    )
  );
  const overlapBanquet = sameFloorBanquets.some((b) =>
    rectsOverlap(
      { x: left, y: top, w: width, h: height },
      { x: b.canvasX, y: b.canvasY, w: b.canvasWidth, h: b.canvasHeight }
    )
  );
  if (overlapTable || overlapBanquet) {
    sendError(res, 400, "OVERLAP", "Banquet overlaps an existing table or banquet.");
    return;
  }
  const now = new Date().toISOString();
  const countOnFloor = Number(
    db.select({ c: count() }).from(banquets).where(eq(banquets.floorId, floorId)).get()?.c ?? 0
  );
  const ins = db
    .insert(banquets)
    .values({
      floorId,
      branchId,
      sectionId: nearest.id,
      name: nameRaw || `Banquet ${countOnFloor + 1}`,
      capacity,
      canvasX: left,
      canvasY: top,
      canvasWidth: width,
      canvasHeight: height,
      status: "available",
      isActive: 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  if (!ins) {
    sendError(res, 500, "INSERT_FAILED", "Could not create banquet.");
    return;
  }
  insertAuditLog({
    userId,
    action: "BANQUET_ADDED",
    entityType: "banquet",
    entityId: ins.id,
    oldValue: null,
    newValue: { floor_id: floorId, section_id: nearest.id, name: ins.name },
  });
  sendSuccess(res, { banquet: ins });
});

router.put("/banquets/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid banquet id.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const db = getDb();
  const cur = db.select().from(banquets).where(and(eq(banquets.id, id), eq(banquets.branchId, branchId))).get();
  if (!cur || !cur.isActive) {
    sendError(res, 404, "NOT_FOUND", "Banquet not found.");
    return;
  }
  const x = typeof body.canvas_x === "number" && Number.isFinite(body.canvas_x) ? body.canvas_x : cur.canvasX;
  const y = typeof body.canvas_y === "number" && Number.isFinite(body.canvas_y) ? body.canvas_y : cur.canvasY;
  const wIn = typeof body.canvas_width === "number" && Number.isFinite(body.canvas_width) ? body.canvas_width : cur.canvasWidth;
  const hIn = typeof body.canvas_height === "number" && Number.isFinite(body.canvas_height) ? body.canvas_height : cur.canvasHeight;
  const width = Math.max(240, wIn);
  const height = Math.max(160, hIn);

  let nextName = cur.name;
  if (typeof body.name === "string") {
    const trimmed = body.name.trim();
    if (!trimmed) {
      sendError(res, 400, "INVALID_NAME", "Banquet name cannot be empty.");
      return;
    }
    nextName = trimmed;
  }

  let nextCapacity = cur.capacity;
  if (body.capacity !== undefined) {
    const cap =
      typeof body.capacity === "number"
        ? Math.trunc(body.capacity)
        : typeof body.capacity === "string" && body.capacity.trim() !== ""
          ? Number.parseInt(body.capacity, 10)
          : NaN;
    if (!Number.isInteger(cap) || cap < 1) {
      sendError(res, 400, "INVALID_CAPACITY", "Capacity must be a positive integer.");
      return;
    }
    nextCapacity = cap;
  }

  const geometryChanged =
    Math.abs(x - cur.canvasX) > 0.001 ||
    Math.abs(y - cur.canvasY) > 0.001 ||
    Math.abs(width - cur.canvasWidth) > 0.001 ||
    Math.abs(height - cur.canvasHeight) > 0.001;
  const metaChanged = nextName !== cur.name || nextCapacity !== cur.capacity;

  if (!geometryChanged && !metaChanged) {
    sendSuccess(res, { ok: true });
    return;
  }

  if (geometryChanged) {
    const overlapTable = db
      .select()
      .from(restaurantTables)
      .where(and(eq(restaurantTables.floorId, cur.floorId), eq(restaurantTables.branchId, branchId), eq(restaurantTables.isActive, 1)))
      .all()
      .some((t) =>
        rectsOverlap(
          { x, y, w: width, h: height },
          { x: t.canvasX, y: t.canvasY, w: t.canvasWidth, h: t.canvasHeight }
        )
      );
    const overlapBanquet = db
      .select()
      .from(banquets)
      .where(
        and(
          eq(banquets.floorId, cur.floorId),
          eq(banquets.branchId, branchId),
          eq(banquets.isActive, 1),
          sql`${banquets.id} <> ${id}`
        )
      )
      .all()
      .some((b) =>
        rectsOverlap(
          { x, y, w: width, h: height },
          { x: b.canvasX, y: b.canvasY, w: b.canvasWidth, h: b.canvasHeight }
        )
      );
    if (overlapTable || overlapBanquet) {
      sendError(res, 400, "OVERLAP", "Banquet overlaps another table or banquet.");
      return;
    }
  }

  const now = new Date().toISOString();
  db.update(banquets)
    .set({
      canvasX: x,
      canvasY: y,
      canvasWidth: width,
      canvasHeight: height,
      name: nextName,
      capacity: nextCapacity,
      updatedAt: now,
    })
    .where(eq(banquets.id, id))
    .run();
  insertAuditLog({
    userId,
    action: "BANQUET_UPDATED",
    entityType: "banquet",
    entityId: id,
    oldValue: {
      name: cur.name,
      capacity: cur.capacity,
      x: cur.canvasX,
      y: cur.canvasY,
      w: cur.canvasWidth,
      h: cur.canvasHeight,
    },
    newValue: { name: nextName, capacity: nextCapacity, x, y, w: width, h: height },
  });
  emitInfrastructureUpdated({ banquet_id: id, branch_id: branchId });
  sendSuccess(res, { ok: true });
});

router.delete("/banquets/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid banquet id.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const db = getDb();
  const cur = db.select().from(banquets).where(and(eq(banquets.id, id), eq(banquets.branchId, branchId))).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Banquet not found.");
    return;
  }
  if (cur.isActive === 0) {
    const hasBooking = db
      .select({ id: banquetBookings.id })
      .from(banquetBookings)
      .where(eq(banquetBookings.banquetId, id))
      .limit(1)
      .get();
    if (hasBooking) {
      sendError(res, 409, "HAS_HISTORY", "This removed banquet still has booking history and cannot be purged.");
      return;
    }
    db.delete(banquets).where(and(eq(banquets.id, id), eq(banquets.branchId, branchId))).run();
    emitInfrastructureUpdated({ banquet_id: id, deleted: true, branch_id: branchId, purged: true });
    sendSuccess(res, { ok: true, purged: true });
    return;
  }
  db
    .update(banquets)
    .set({ isActive: 0, updatedAt: new Date().toISOString() })
    .where(and(eq(banquets.id, id), eq(banquets.branchId, branchId)))
    .run();
  insertAuditLog({
    userId,
    action: "BANQUET_DELETED",
    entityType: "banquet",
    entityId: id,
    oldValue: { name: cur.name },
    newValue: null,
  });
  emitInfrastructureUpdated({ banquet_id: id, deleted: true, branch_id: branchId });
  sendSuccess(res, { ok: true });
});

router.put("/sections/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid section id.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const db = getDb();
  const cur = db.select().from(sections).where(and(eq(sections.id, id), eq(sections.branchId, branchId))).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Section not found.");
    return;
  }
  const now = new Date().toISOString();
  const patch: Partial<typeof sections.$inferInsert> = { updatedAt: now };
  if (typeof req.body?.name === "string" && req.body.name.trim()) {
    patch.name = req.body.name.trim();
  }
  for (const [key, col] of [
    ["canvas_x", "canvasX"],
    ["canvas_y", "canvasY"],
    ["canvas_width", "canvasWidth"],
    ["canvas_height", "canvasHeight"],
  ] as const) {
    if (typeof req.body?.[key] === "number" && Number.isFinite(req.body[key])) {
      (patch as Record<string, number>)[col] = req.body[key];
    }
  }
  db.update(sections).set(patch).where(eq(sections.id, id)).run();
  insertAuditLog({
    userId,
    action: "SECTION_RENAMED",
    entityType: "section",
    entityId: id,
    oldValue: { name: cur.name },
    newValue: patch,
  });
  sendSuccess(res, { ok: true });
});

router.delete("/sections/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid section id.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const db = getDb();
  const cur = db.select().from(sections).where(and(eq(sections.id, id), eq(sections.branchId, branchId))).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Section not found.");
    return;
  }
  const now = new Date().toISOString();
  db.transaction((tx) => {
    let fallbackSection = tx
      .select()
      .from(sections)
      .where(and(eq(sections.floorId, cur.floorId), eq(sections.branchId, branchId), sql`${sections.id} <> ${id}`))
      .orderBy(asc(sections.id))
      .get();

    // Keep deletion non-blocking: if no sibling section exists, create one and re-link entities.
    if (!fallbackSection) {
      fallbackSection = tx
        .insert(sections)
        .values({
          floorId: cur.floorId,
          branchId,
          name: "General",
          canvasX: 0,
          canvasY: 0,
          canvasWidth: 8000,
          canvasHeight: 6000,
          sortOrder: 9999,
          isActive: 1,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
    }

    if (!fallbackSection) {
      throw new Error("FALLBACK_SECTION_CREATE_FAILED");
    }

    tx.update(restaurantTables)
      .set({ sectionId: fallbackSection.id })
      .where(and(eq(restaurantTables.sectionId, id), eq(restaurantTables.branchId, branchId)))
      .run();
    tx.update(banquets)
      .set({ sectionId: fallbackSection.id, updatedAt: now })
      .where(and(eq(banquets.sectionId, id), eq(banquets.branchId, branchId)))
      .run();
    tx.delete(sections).where(and(eq(sections.id, id), eq(sections.branchId, branchId))).run();
  });
  insertAuditLog({
    userId,
    action: "SECTION_DELETED",
    entityType: "section",
    entityId: id,
    oldValue: cur ? { name: cur.name } : null,
    newValue: null,
  });
  sendSuccess(res, { ok: true });
});

export { router as infrastructureRouter };
