import { Router, type Request } from "express";
import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "../db";
import {
  customers,
  items,
  loyaltyConfig,
  loyaltyDealItems,
  loyaltyDeals,
  loyaltyTransactions,
  orders,
  variants,
} from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";

const router = Router();

const requireBranchId = (req: Request, res: Parameters<typeof sendError>[0]): string | null => {
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return branchId;
};

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

interface DealItemPayload {
  id: number;
  variant_id: number;
  variant_name: string;
  item_name: string;
  quantity: number;
  current_price_paise: number;
}

interface DealPayload {
  id: number;
  branch_id: string;
  name: string;
  description: string | null;
  points_required: number;
  is_active: boolean;
  items: DealItemPayload[];
  created_at: string;
  updated_at: string;
}

const loadDealItems = (
  tx: ReturnType<typeof getDb>,
  dealId: number,
  branchId: string
): DealItemPayload[] => {
  void branchId;
  const rows = tx
    .select({
      id: loyaltyDealItems.id,
      variantId: loyaltyDealItems.variantId,
      quantity: loyaltyDealItems.quantity,
      variantName: variants.name,
      variantPrice: variants.price,
      itemName: items.name,
    })
    .from(loyaltyDealItems)
    .innerJoin(variants, eq(loyaltyDealItems.variantId, variants.id))
    .innerJoin(items, eq(variants.itemId, items.id))
    .where(eq(loyaltyDealItems.dealId, dealId))
    .orderBy(asc(loyaltyDealItems.id))
    .all();
  return rows.map((r) => ({
    id: r.id,
    variant_id: r.variantId,
    variant_name: r.variantName ?? "(missing variant)",
    item_name: r.itemName ?? "(missing item)",
    quantity: r.quantity,
    current_price_paise: r.variantPrice,
  }));
};

const serializeDeal = (
  tx: ReturnType<typeof getDb>,
  row: typeof loyaltyDeals.$inferSelect
): DealPayload => ({
  id: row.id,
  branch_id: row.branchId,
  name: row.name,
  description: row.description ?? null,
  points_required: row.pointsRequired,
  is_active: row.isActive === 1,
  items: loadDealItems(tx, row.id, row.branchId),
  created_at: row.createdAt,
  updated_at: row.updatedAt,
});

interface ParsedDealItem {
  variant_id: number;
  quantity: number;
}

const parseItems = (raw: unknown): ParsedDealItem[] | null => {
  if (!Array.isArray(raw)) {
    return null;
  }
  const out: ParsedDealItem[] = [];
  const seen = new Set<number>();
  for (const it of raw) {
    if (!it || typeof it !== "object") return null;
    const obj = it as Record<string, unknown>;
    const vid = Number(obj.variant_id);
    const qty = obj.quantity === undefined ? 1 : Number(obj.quantity);
    if (!Number.isInteger(vid) || vid <= 0) return null;
    if (!Number.isInteger(qty) || qty <= 0) return null;
    if (seen.has(vid)) return null;
    seen.add(vid);
    out.push({ variant_id: vid, quantity: qty });
  }
  return out;
};

/**
 * Branch IDs are declared TEXT in the schema but legacy data + cross-platform binding
 * means we sometimes see numeric (`1`), float-string (`"1.0"`), and integer-string
 * (`"1"`) variants of the same id flowing through SQLite ↔ Drizzle ↔ JS. Normalizing
 * via `String(...).replace(/\.0$/, "")` lets us compare them safely without rejecting
 * legitimate matches just because of a representation difference.
 */
const branchIdsEqual = (a: unknown, b: unknown): boolean => {
  if (a == null || b == null) return false;
  const norm = (v: unknown): string => String(v).replace(/\.0$/, "").trim();
  return norm(a) === norm(b);
};

const validateVariantsForBranch = (
  tx: ReturnType<typeof getDb>,
  branchId: string,
  parsed: ParsedDealItem[]
): { ok: true } | { ok: false; message: string } => {
  if (parsed.length === 0) {
    return { ok: false, message: "Add at least one item to the deal." };
  }
  for (const it of parsed) {
    const v = tx
      .select({
        id: variants.id,
        isActive: variants.isActive,
        branchId: variants.branchId,
        itemBranchId: items.branchId,
      })
      .from(variants)
      .innerJoin(items, eq(variants.itemId, items.id))
      .where(eq(variants.id, it.variant_id))
      .get();
    if (!v) {
      return { ok: false, message: "One of the selected items does not exist." };
    }
    // Match against either the variant's own branch or the parent item's branch.
    // The fall-through to the item is defensive: it covers legacy variants whose
    // branch_id was never backfilled (e.g. older POST /menu/items/:id/variants
    // inserts that pre-dated the branchId being passed in).
    if (!branchIdsEqual(v.branchId, branchId) && !branchIdsEqual(v.itemBranchId, branchId)) {
      return { ok: false, message: "An item does not belong to the active branch." };
    }
    if (v.isActive !== 1) {
      return { ok: false, message: "An item is inactive and cannot be included in a deal." };
    }
  }
  return { ok: true };
};

router.get("/deals", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_SETTINGS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  try {
    const activeOnly = req.query.active_only === "true" || req.query.active_only === "1";
    const db = getDb();
    const where = activeOnly
      ? and(eq(loyaltyDeals.branchId, branchId), eq(loyaltyDeals.isActive, 1))
      : eq(loyaltyDeals.branchId, branchId);
    const rows = db
      .select()
      .from(loyaltyDeals)
      .where(where!)
      .orderBy(asc(loyaltyDeals.pointsRequired), asc(loyaltyDeals.id))
      .all();
    sendSuccess(res, { deals: rows.map((r) => serializeDeal(db, r)) });
  } catch (e) {
    console.error("[loyalty/deals list]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/deals", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  try {
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      sendError(res, 400, "VALIDATION_ERROR", "Deal name is required.");
      return;
    }
    const pointsRequired = Number(body.points_required);
    if (!Number.isInteger(pointsRequired) || pointsRequired < 1) {
      sendError(res, 400, "VALIDATION_ERROR", "Points required must be a positive integer.");
      return;
    }
    const description =
      typeof body.description === "string" && body.description.trim() ? body.description.trim() : null;
    const itemsParsed = parseItems(body.items);
    if (!itemsParsed) {
      sendError(res, 400, "VALIDATION_ERROR", "items must be a non-empty array of {variant_id, quantity}.");
      return;
    }

    const db = getDb();
    const validation = validateVariantsForBranch(db, branchId, itemsParsed);
    if (!validation.ok) {
      sendError(res, 400, "VALIDATION_ERROR", validation.message);
      return;
    }

    const created = db.transaction((tx) => {
      const ins = tx
        .insert(loyaltyDeals)
        .values({
          branchId,
          name,
          description,
          pointsRequired,
          isActive: body.is_active === false ? 0 : 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
        .returning()
        .get();
      if (!ins) throw new Error("INSERT_FAILED");
      for (const it of itemsParsed) {
        tx.insert(loyaltyDealItems)
          .values({ dealId: ins.id, variantId: it.variant_id, quantity: it.quantity })
          .run();
      }
      return ins;
    });

    insertAuditLog({
      userId: getUserId(req),
      branchId,
      action: "LOYALTY_DEAL_CREATED",
      entityType: "loyalty_deal",
      entityId: created.id,
      oldValue: null,
      newValue: { name, points_required: pointsRequired, items: itemsParsed },
    });

    sendSuccess(res, { deal: serializeDeal(getDb(), created) }, 201);
  } catch (e) {
    console.error("[loyalty/deals create]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/deals/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id ?? "", 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid deal id.");
    return;
  }
  try {
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const db = getDb();
    const existing = db
      .select()
      .from(loyaltyDeals)
      .where(and(eq(loyaltyDeals.id, id), eq(loyaltyDeals.branchId, branchId)))
      .get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Loyalty deal not found.");
      return;
    }

    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : existing.name;
    const pointsRaw = body.points_required === undefined ? existing.pointsRequired : Number(body.points_required);
    if (!Number.isInteger(pointsRaw) || pointsRaw < 1) {
      sendError(res, 400, "VALIDATION_ERROR", "Points required must be a positive integer.");
      return;
    }
    const description =
      body.description === undefined
        ? existing.description
        : typeof body.description === "string" && body.description.trim()
          ? body.description.trim()
          : null;
    const isActive = body.is_active === undefined ? existing.isActive : body.is_active === false ? 0 : 1;

    let itemsParsed: ParsedDealItem[] | null = null;
    if (body.items !== undefined) {
      itemsParsed = parseItems(body.items);
      if (!itemsParsed) {
        sendError(res, 400, "VALIDATION_ERROR", "items must be a non-empty array of {variant_id, quantity}.");
        return;
      }
      const validation = validateVariantsForBranch(db, branchId, itemsParsed);
      if (!validation.ok) {
        sendError(res, 400, "VALIDATION_ERROR", validation.message);
        return;
      }
    }

    const oldSnapshot = {
      name: existing.name,
      points_required: existing.pointsRequired,
      is_active: existing.isActive === 1,
      description: existing.description,
    };

    const updated = db.transaction((tx) => {
      tx.update(loyaltyDeals)
        .set({
          name,
          pointsRequired: pointsRaw,
          description,
          isActive,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(loyaltyDeals.id, id))
        .run();
      if (itemsParsed) {
        // Replace all deal items in one shot (delete old, insert new) so the picker can be
        // pristine with whatever the admin saved.
        tx.delete(loyaltyDealItems).where(eq(loyaltyDealItems.dealId, id)).run();
        for (const it of itemsParsed) {
          tx.insert(loyaltyDealItems)
            .values({ dealId: id, variantId: it.variant_id, quantity: it.quantity })
            .run();
        }
      }
      return tx.select().from(loyaltyDeals).where(eq(loyaltyDeals.id, id)).get()!;
    });

    insertAuditLog({
      userId: getUserId(req),
      branchId,
      action: "LOYALTY_DEAL_UPDATED",
      entityType: "loyalty_deal",
      entityId: id,
      oldValue: oldSnapshot,
      newValue: {
        name,
        points_required: pointsRaw,
        is_active: isActive === 1,
        description,
      },
    });

    sendSuccess(res, { deal: serializeDeal(db, updated) });
  } catch (e) {
    console.error("[loyalty/deals update]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

/**
 * Toggle the active flag for a deal. Kept separate from PUT for two reasons: it has a
 * tighter contract (no other fields can sneak through) and the UI calls it from the card
 * grid without opening the edit modal.
 */
router.post("/deals/:id/toggle", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id ?? "", 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid deal id.");
    return;
  }
  try {
    const db = getDb();
    const existing = db
      .select()
      .from(loyaltyDeals)
      .where(and(eq(loyaltyDeals.id, id), eq(loyaltyDeals.branchId, branchId)))
      .get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Loyalty deal not found.");
      return;
    }
    const next = existing.isActive === 1 ? 0 : 1;
    db.update(loyaltyDeals)
      .set({ isActive: next, updatedAt: new Date().toISOString() })
      .where(eq(loyaltyDeals.id, id))
      .run();
    const after = db.select().from(loyaltyDeals).where(eq(loyaltyDeals.id, id)).get()!;

    insertAuditLog({
      userId: getUserId(req),
      branchId,
      action: "LOYALTY_DEAL_UPDATED",
      entityType: "loyalty_deal",
      entityId: id,
      oldValue: { is_active: existing.isActive === 1 },
      newValue: { is_active: next === 1 },
    });

    sendSuccess(res, { deal: serializeDeal(db, after) });
  } catch (e) {
    console.error("[loyalty/deals toggle]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

/**
 * Hard-delete the deal if it has never been used in an order; otherwise soft-disable so
 * historical receipts retain their `loyalty_deal_id` reference. Spec Part 2: hard delete
 * vs soft disable based on usage in `orders` (not receipts).
 */
router.delete("/deals/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id ?? "", 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid deal id.");
    return;
  }
  try {
    const db = getDb();
    const existing = db
      .select()
      .from(loyaltyDeals)
      .where(and(eq(loyaltyDeals.id, id), eq(loyaltyDeals.branchId, branchId)))
      .get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Loyalty deal not found.");
      return;
    }
    const usage = db.select({ id: orders.id }).from(orders).where(eq(orders.loyaltyDealId, id)).limit(1).get();

    if (usage) {
      // Soft-disable. Keep the row + items so historical orders still resolve `loyalty_deal_id`.
      db.update(loyaltyDeals)
        .set({ isActive: 0, updatedAt: new Date().toISOString() })
        .where(eq(loyaltyDeals.id, id))
        .run();
      insertAuditLog({
        userId: getUserId(req),
        branchId,
        action: "LOYALTY_DEAL_UPDATED",
        entityType: "loyalty_deal",
        entityId: id,
        oldValue: { is_active: existing.isActive === 1 },
        newValue: { is_active: false, soft_disabled_due_to_history: true },
      });
      sendSuccess(res, { outcome: "disabled" });
      return;
    }

    db.transaction((tx) => {
      tx.delete(loyaltyDealItems).where(eq(loyaltyDealItems.dealId, id)).run();
      tx.delete(loyaltyDeals).where(eq(loyaltyDeals.id, id)).run();
    });
    insertAuditLog({
      userId: getUserId(req),
      branchId,
      action: "LOYALTY_DEAL_DELETED",
      entityType: "loyalty_deal",
      entityId: id,
      oldValue: { name: existing.name, points_required: existing.pointsRequired },
      newValue: null,
    });
    sendSuccess(res, { outcome: "deleted" });
  } catch (e) {
    console.error("[loyalty/deals delete]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

/**
 * Eligible deals for the customer linked to the active order. Returns the deals whose
 * `points_required <= customer.loyalty_points`, plus the customer's balance and the gap
 * to the next deal they can't yet afford. Used by the orders right panel dropdown.
 */
router.get("/eligible-deals/:customerId", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const customerId = Number.parseInt(req.params.customerId ?? "", 10);
  if (!Number.isInteger(customerId)) {
    sendError(res, 400, "INVALID_ID", "Invalid customer id.");
    return;
  }
  try {
    const db = getDb();
    const cfg = db.select().from(loyaltyConfig).where(eq(loyaltyConfig.branchId, branchId)).get();
    if (!cfg || cfg.isEnabled !== 1) {
      sendSuccess(res, { enabled: false, loyalty_points: 0, eligible_deals: [], next_deal_gap: null });
      return;
    }
    const cust = db.select().from(customers).where(eq(customers.id, customerId)).get();
    if (!cust) {
      sendError(res, 404, "CUSTOMER_NOT_FOUND", "Customer not found.");
      return;
    }
    const balance = cust.loyaltyPoints;
    const allDeals = db
      .select()
      .from(loyaltyDeals)
      .where(and(eq(loyaltyDeals.branchId, branchId), eq(loyaltyDeals.isActive, 1)))
      .orderBy(asc(loyaltyDeals.pointsRequired), asc(loyaltyDeals.id))
      .all();

    const eligible = allDeals.filter((d) => d.pointsRequired <= balance).map((d) => serializeDeal(db, d));
    const cheapestUnaffordable = allDeals.find((d) => d.pointsRequired > balance) ?? null;
    const nextDealGap = cheapestUnaffordable
      ? {
          deal_id: cheapestUnaffordable.id,
          deal_name: cheapestUnaffordable.name,
          points_required: cheapestUnaffordable.pointsRequired,
          gap: cheapestUnaffordable.pointsRequired - balance,
        }
      : null;

    sendSuccess(res, {
      enabled: true,
      loyalty_points: balance,
      eligible_deals: eligible,
      next_deal_gap: nextDealGap,
    });
  } catch (e) {
    console.error("[loyalty/eligible-deals]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

/**
 * Per-customer point-change history. Used by the customer detail view in the Customers
 * module. Paginated; rows are immutable so a forward pagination cursor is unnecessary.
 */
router.get("/customer/:customerId/history", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const customerId = Number.parseInt(req.params.customerId ?? "", 10);
  if (!Number.isInteger(customerId)) {
    sendError(res, 400, "INVALID_ID", "Invalid customer id.");
    return;
  }
  try {
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? "10"), 10) || 10));
    const offset = (page - 1) * limit;

    const db = getDb();
    const cfg = db.select().from(loyaltyConfig).where(eq(loyaltyConfig.branchId, branchId)).get();
    const enabled = cfg?.isEnabled === 1;
    const txs = db
      .select()
      .from(loyaltyTransactions)
      .where(
        and(eq(loyaltyTransactions.customerId, customerId), eq(loyaltyTransactions.branchId, branchId))
      )
      .orderBy(desc(loyaltyTransactions.createdAt), desc(loyaltyTransactions.id))
      .limit(limit)
      .offset(offset)
      .all();

    sendSuccess(res, {
      enabled,
      transactions: txs.map((t) => ({
        id: t.id,
        type: t.type,
        points: t.points,
        reference_type: t.referenceType,
        reference_id: t.referenceId,
        notes: t.notes ?? null,
        created_at: t.createdAt,
      })),
      page,
      limit,
    });
  } catch (e) {
    console.error("[loyalty/customer history]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const loyaltyRouter = router;
