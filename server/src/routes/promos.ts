import { Router, type Request } from "express";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  categories as menuCategories,
  items as menuItems,
  outletConfig,
  promoRuleCategories,
  promoRuleItems,
  promoRules,
} from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { insertAuditLog } from "../lib/audit-log";
import { checkPermission } from "../lib/permissions";
import { evaluateActivePromos } from "../lib/promo-evaluator";

const router = Router();

const branchIdsEqual = (a: unknown, b: unknown): boolean => {
  if (a == null || b == null) return false;
  const norm = (v: unknown): string => String(v).replace(/\.0$/, "").trim();
  return norm(a) === norm(b);
};

const requireBranchId = (req: Request, res: Parameters<typeof sendError>[0]): string | null => {
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return String(branchId).replace(/\.0$/, "").trim();
};

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const VALID_DAYS = new Set(["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]);
const VALID_MODES = new Set(["DINE_IN", "TAKEAWAY", "DELIVERY"]);

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

const parseStringArray = (raw: unknown, allowed: Set<string>): string[] | null => {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== "string") return null;
    const u = v.trim().toUpperCase();
    if (!allowed.has(u)) return null;
    if (!seen.has(u)) {
      seen.add(u);
      out.push(u);
    }
  }
  return out;
};

const parseIntArray = (raw: unknown): number[] | null => {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: number[] = [];
  const seen = new Set<number>();
  for (const v of raw) {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) return null;
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
};

interface PromoBody {
  name: string;
  ruleMode: "TIME_BASED" | "DAY_BASED" | "COMBINED";
  applicableDays: string[];
  timeFrom: string | null;
  timeTo: string | null;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  appliesTo: "ALL" | "CATEGORY" | "SPECIFIC";
  categoryIds: number[];
  itemIds: number[];
  excludedServiceModes: string[];
  discountType: "PERCENTAGE" | "FLAT";
  discountValue: number;
  applicationMode: "ONE_BILL" | "PER_LINE";
  isActive: number;
}

type ParseResult = { ok: true; value: PromoBody } | { ok: false; message: string };

const parseBody = (raw: Record<string, unknown>): ParseResult => {
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return { ok: false, message: "Promo name is required." };
  if (name.length > 80) return { ok: false, message: "Promo name must be 80 characters or fewer." };

  const ruleModeRaw = typeof raw.rule_mode === "string" ? raw.rule_mode.trim().toUpperCase() : "COMBINED";
  if (!["TIME_BASED", "DAY_BASED", "COMBINED"].includes(ruleModeRaw)) {
    return { ok: false, message: "rule_mode must be TIME_BASED, DAY_BASED or COMBINED." };
  }
  const ruleMode = ruleModeRaw as PromoBody["ruleMode"];

  const days = parseStringArray(raw.applicable_days, VALID_DAYS);
  if (days === null) return { ok: false, message: "applicable_days must be MON..SUN strings." };
  if (ruleMode !== "TIME_BASED" && days.length === 0) {
    return { ok: false, message: "Pick at least one day for day-based or combined rules." };
  }

  const timeFromRaw = raw.time_from === null || raw.time_from === undefined || raw.time_from === "" ? null : String(raw.time_from);
  const timeToRaw = raw.time_to === null || raw.time_to === undefined || raw.time_to === "" ? null : String(raw.time_to);
  const timeFrom = timeFromRaw && HHMM_RE.test(timeFromRaw) ? timeFromRaw : null;
  const timeTo = timeToRaw && HHMM_RE.test(timeToRaw) ? timeToRaw : null;
  if (ruleMode !== "DAY_BASED") {
    if (!timeFrom || !timeTo) {
      return { ok: false, message: "Time-based rules need a valid HH:MM start and end time." };
    }
  }

  const effFromRaw =
    raw.effective_from === null || raw.effective_from === undefined || raw.effective_from === "" ? null : String(raw.effective_from);
  const effUntilRaw =
    raw.effective_until === null || raw.effective_until === undefined || raw.effective_until === "" ? null : String(raw.effective_until);
  if (effFromRaw && !YMD_RE.test(effFromRaw)) {
    return { ok: false, message: "effective_from must be YYYY-MM-DD." };
  }
  if (effUntilRaw && !YMD_RE.test(effUntilRaw)) {
    return { ok: false, message: "effective_until must be YYYY-MM-DD." };
  }
  if (effFromRaw && effUntilRaw && effFromRaw > effUntilRaw) {
    return { ok: false, message: "Effective Until cannot be earlier than Effective From." };
  }

  const appliesToRaw = typeof raw.applies_to === "string" ? raw.applies_to.trim().toUpperCase() : "ALL";
  if (!["ALL", "CATEGORY", "SPECIFIC"].includes(appliesToRaw)) {
    return { ok: false, message: "applies_to must be ALL, CATEGORY or SPECIFIC." };
  }
  const appliesTo = appliesToRaw as PromoBody["appliesTo"];

  const categoryIds = parseIntArray(raw.category_ids);
  if (categoryIds === null) return { ok: false, message: "category_ids must be an array of positive integers." };
  const itemIds = parseIntArray(raw.item_ids);
  if (itemIds === null) return { ok: false, message: "item_ids must be an array of positive integers." };

  if (appliesTo === "CATEGORY" && categoryIds.length === 0) {
    return { ok: false, message: "Pick at least one category for category-scoped promos." };
  }
  if (appliesTo === "SPECIFIC" && itemIds.length === 0) {
    return { ok: false, message: "Pick at least one item for specific-item promos." };
  }

  const excluded = parseStringArray(raw.excluded_service_modes, VALID_MODES);
  if (excluded === null) return { ok: false, message: "excluded_service_modes must be a list of DINE_IN/TAKEAWAY/DELIVERY." };

  const discountTypeRaw = typeof raw.discount_type === "string" ? raw.discount_type.trim().toUpperCase() : "PERCENTAGE";
  if (discountTypeRaw !== "PERCENTAGE" && discountTypeRaw !== "FLAT") {
    return { ok: false, message: "discount_type must be PERCENTAGE or FLAT." };
  }
  const discountType = discountTypeRaw as PromoBody["discountType"];
  const discountValue = Number(raw.discount_value);
  if (!Number.isInteger(discountValue) || discountValue <= 0) {
    return { ok: false, message: "discount_value must be a positive integer (percent×100 or paise)." };
  }
  if (discountType === "PERCENTAGE" && discountValue > 10000) {
    return { ok: false, message: "Percentage discount cannot exceed 100%." };
  }

  const applicationModeRaw = typeof raw.application_mode === "string" ? raw.application_mode.trim().toUpperCase() : "ONE_BILL";
  if (applicationModeRaw !== "ONE_BILL" && applicationModeRaw !== "PER_LINE") {
    return { ok: false, message: "application_mode must be ONE_BILL or PER_LINE." };
  }
  const applicationMode = applicationModeRaw as PromoBody["applicationMode"];

  const isActive = raw.is_active === false || raw.is_active === 0 ? 0 : 1;

  return {
    ok: true,
    value: {
      name,
      ruleMode,
      applicableDays: days,
      timeFrom,
      timeTo,
      effectiveFrom: effFromRaw,
      effectiveUntil: effUntilRaw,
      appliesTo,
      categoryIds,
      itemIds,
      excludedServiceModes: excluded,
      discountType,
      discountValue,
      applicationMode,
      isActive,
    },
  };
};

const validateCategoriesForBranch = (
  db: ReturnType<typeof getDb>,
  branchId: string,
  ids: number[]
): { ok: true } | { ok: false; message: string } => {
  if (ids.length === 0) return { ok: true };
  const rows = db
    .select({ id: menuCategories.id, branchId: menuCategories.branchId })
    .from(menuCategories)
    .where(sql`${menuCategories.id} IN (${sql.join(ids, sql`, `)})`)
    .all();
  if (rows.length !== ids.length) {
    return { ok: false, message: "One of the selected categories does not exist." };
  }
  for (const r of rows) {
    if (!branchIdsEqual(r.branchId, branchId)) {
      return { ok: false, message: "A selected category does not belong to the active branch." };
    }
  }
  return { ok: true };
};

const validateItemsForBranch = (
  db: ReturnType<typeof getDb>,
  branchId: string,
  ids: number[]
): { ok: true } | { ok: false; message: string } => {
  if (ids.length === 0) return { ok: true };
  const rows = db
    .select({ id: menuItems.id, branchId: menuItems.branchId })
    .from(menuItems)
    .where(sql`${menuItems.id} IN (${sql.join(ids, sql`, `)})`)
    .all();
  if (rows.length !== ids.length) {
    return { ok: false, message: "One of the selected items does not exist." };
  }
  for (const r of rows) {
    if (!branchIdsEqual(r.branchId, branchId)) {
      return { ok: false, message: "A selected item does not belong to the active branch." };
    }
  }
  return { ok: true };
};

interface PromoPayload {
  id: number;
  branch_id: string;
  name: string;
  rule_mode: string;
  applicable_days: string[];
  time_from: string | null;
  time_to: string | null;
  effective_from: string | null;
  effective_until: string | null;
  applies_to: string;
  category_ids: number[];
  item_ids: number[];
  excluded_service_modes: string[];
  discount_type: string;
  discount_value: number;
  application_mode: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

const parseJsonArray = (raw: string | null | undefined): string[] => {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((x) => String(x)) : [];
  } catch {
    return [];
  }
};

const serializePromo = (
  db: ReturnType<typeof getDb>,
  row: typeof promoRules.$inferSelect
): PromoPayload => {
  const cats = db
    .select({ id: promoRuleCategories.categoryId })
    .from(promoRuleCategories)
    .where(eq(promoRuleCategories.promoRuleId, row.id))
    .all();
  const itemRows = db
    .select({ id: promoRuleItems.itemId })
    .from(promoRuleItems)
    .where(eq(promoRuleItems.promoRuleId, row.id))
    .all();
  return {
    id: row.id,
    branch_id: row.branchId,
    name: row.name,
    rule_mode: row.ruleMode,
    applicable_days: parseJsonArray(row.applicableDays),
    time_from: row.timeFrom ?? null,
    time_to: row.timeTo ?? null,
    effective_from: row.effectiveFrom ?? null,
    effective_until: row.effectiveUntil ?? null,
    applies_to: row.appliesTo,
    category_ids: cats.map((c) => c.id),
    item_ids: itemRows.map((c) => c.id),
    excluded_service_modes: parseJsonArray(row.excludedServiceModes),
    discount_type: row.discountType,
    discount_value: row.discountValue,
    application_mode: row.applicationMode,
    is_active: row.isActive === 1,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
};

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_SETTINGS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  try {
    const db = getDb();
    const rows = db
      .select()
      .from(promoRules)
      .where(eq(promoRules.branchId, branchId))
      .orderBy(asc(promoRules.name), asc(promoRules.id))
      .all();
    sendSuccess(res, { promos: rows.map((r) => serializePromo(db, r)) });
  } catch (e) {
    console.error("[promos list]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.get("/eligible", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  try {
    const serviceModeRaw = typeof req.query.service_mode === "string" ? req.query.service_mode : "";
    const db = getDb();
    const outlet = db.select().from(outletConfig).limit(1).get();
    const tz = outlet?.timezone && String(outlet.timezone).trim() ? String(outlet.timezone) : "UTC";
    const active = evaluateActivePromos({
      branchId,
      serviceMode: serviceModeRaw || null,
      timeZone: tz,
    });
    sendSuccess(res, {
      promos: active.map((p) => ({
        id: p.id,
        name: p.name,
        rule_mode: p.ruleMode,
        applies_to: p.appliesTo,
        discount_type: p.discountType,
        discount_value: p.discountValue,
        application_mode: p.applicationMode,
        eligible_item_ids: p.eligibleItemIds == null ? null : Array.from(p.eligibleItemIds),
      })),
    });
  } catch (e) {
    console.error("[promos eligible]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.get("/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_SETTINGS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const id = Number.parseInt(req.params.id ?? "", 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid promo id.");
    return;
  }
  try {
    const db = getDb();
    const row = db
      .select()
      .from(promoRules)
      .where(and(eq(promoRules.id, id), eq(promoRules.branchId, branchId)))
      .get();
    if (!row) {
      sendError(res, 404, "NOT_FOUND", "Promo rule not found.");
      return;
    }
    sendSuccess(res, { promo: serializePromo(db, row) });
  } catch (e) {
    console.error("[promos get]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  try {
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const parsed = parseBody(body);
    if (!parsed.ok) {
      sendError(res, 400, "VALIDATION_ERROR", parsed.message);
      return;
    }
    const db = getDb();
    const catCheck = validateCategoriesForBranch(db, branchId, parsed.value.categoryIds);
    if (!catCheck.ok) {
      sendError(res, 400, "VALIDATION_ERROR", catCheck.message);
      return;
    }
    const itemCheck = validateItemsForBranch(db, branchId, parsed.value.itemIds);
    if (!itemCheck.ok) {
      sendError(res, 400, "VALIDATION_ERROR", itemCheck.message);
      return;
    }

    const created = db.transaction((tx) => {
      const ins = tx
        .insert(promoRules)
        .values({
          branchId,
          name: parsed.value.name,
          ruleMode: parsed.value.ruleMode,
          applicableDays: parsed.value.applicableDays.length ? JSON.stringify(parsed.value.applicableDays) : null,
          timeFrom: parsed.value.ruleMode === "DAY_BASED" ? null : parsed.value.timeFrom,
          timeTo: parsed.value.ruleMode === "DAY_BASED" ? null : parsed.value.timeTo,
          effectiveFrom: parsed.value.effectiveFrom,
          effectiveUntil: parsed.value.effectiveUntil,
          appliesTo: parsed.value.appliesTo,
          excludedServiceModes: parsed.value.excludedServiceModes.length
            ? JSON.stringify(parsed.value.excludedServiceModes)
            : null,
          discountType: parsed.value.discountType,
          discountValue: parsed.value.discountValue,
          applicationMode: parsed.value.applicationMode,
          isActive: parsed.value.isActive,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
        .returning()
        .get();
      if (!ins) throw new Error("INSERT_FAILED");
      if (parsed.value.appliesTo === "CATEGORY") {
        for (const cid of parsed.value.categoryIds) {
          tx.insert(promoRuleCategories).values({ promoRuleId: ins.id, categoryId: cid }).run();
        }
      } else if (parsed.value.appliesTo === "SPECIFIC") {
        for (const iid of parsed.value.itemIds) {
          tx.insert(promoRuleItems).values({ promoRuleId: ins.id, itemId: iid }).run();
        }
      }
      return ins;
    });

    insertAuditLog({
      userId: getUserId(req),
      branchId,
      action: "PROMO_RULE_CREATED",
      entityType: "promo_rule",
      entityId: created.id,
      oldValue: null,
      newValue: { name: parsed.value.name, applies_to: parsed.value.appliesTo },
    });

    sendSuccess(res, { promo: serializePromo(getDb(), created) }, 201);
  } catch (e) {
    console.error("[promos create]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const id = Number.parseInt(req.params.id ?? "", 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid promo id.");
    return;
  }
  try {
    const db = getDb();
    const existing = db
      .select()
      .from(promoRules)
      .where(and(eq(promoRules.id, id), eq(promoRules.branchId, branchId)))
      .get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Promo rule not found.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const parsed = parseBody(body);
    if (!parsed.ok) {
      sendError(res, 400, "VALIDATION_ERROR", parsed.message);
      return;
    }
    const catCheck = validateCategoriesForBranch(db, branchId, parsed.value.categoryIds);
    if (!catCheck.ok) {
      sendError(res, 400, "VALIDATION_ERROR", catCheck.message);
      return;
    }
    const itemCheck = validateItemsForBranch(db, branchId, parsed.value.itemIds);
    if (!itemCheck.ok) {
      sendError(res, 400, "VALIDATION_ERROR", itemCheck.message);
      return;
    }

    const updated = db.transaction((tx) => {
      tx.update(promoRules)
        .set({
          name: parsed.value.name,
          ruleMode: parsed.value.ruleMode,
          applicableDays: parsed.value.applicableDays.length ? JSON.stringify(parsed.value.applicableDays) : null,
          timeFrom: parsed.value.ruleMode === "DAY_BASED" ? null : parsed.value.timeFrom,
          timeTo: parsed.value.ruleMode === "DAY_BASED" ? null : parsed.value.timeTo,
          effectiveFrom: parsed.value.effectiveFrom,
          effectiveUntil: parsed.value.effectiveUntil,
          appliesTo: parsed.value.appliesTo,
          excludedServiceModes: parsed.value.excludedServiceModes.length
            ? JSON.stringify(parsed.value.excludedServiceModes)
            : null,
          discountType: parsed.value.discountType,
          discountValue: parsed.value.discountValue,
          applicationMode: parsed.value.applicationMode,
          isActive: parsed.value.isActive,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(promoRules.id, id))
        .run();

      tx.delete(promoRuleCategories).where(eq(promoRuleCategories.promoRuleId, id)).run();
      tx.delete(promoRuleItems).where(eq(promoRuleItems.promoRuleId, id)).run();
      if (parsed.value.appliesTo === "CATEGORY") {
        for (const cid of parsed.value.categoryIds) {
          tx.insert(promoRuleCategories).values({ promoRuleId: id, categoryId: cid }).run();
        }
      } else if (parsed.value.appliesTo === "SPECIFIC") {
        for (const iid of parsed.value.itemIds) {
          tx.insert(promoRuleItems).values({ promoRuleId: id, itemId: iid }).run();
        }
      }
      return tx.select().from(promoRules).where(eq(promoRules.id, id)).get()!;
    });

    insertAuditLog({
      userId: getUserId(req),
      branchId,
      action: "PROMO_RULE_UPDATED",
      entityType: "promo_rule",
      entityId: id,
      oldValue: { name: existing.name, applies_to: existing.appliesTo, is_active: existing.isActive === 1 },
      newValue: { name: parsed.value.name, applies_to: parsed.value.appliesTo, is_active: parsed.value.isActive === 1 },
    });

    sendSuccess(res, { promo: serializePromo(db, updated) });
  } catch (e) {
    console.error("[promos update]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/:id/toggle", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const id = Number.parseInt(req.params.id ?? "", 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid promo id.");
    return;
  }
  try {
    const db = getDb();
    const existing = db
      .select()
      .from(promoRules)
      .where(and(eq(promoRules.id, id), eq(promoRules.branchId, branchId)))
      .get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Promo rule not found.");
      return;
    }
    const next = existing.isActive === 1 ? 0 : 1;
    db.update(promoRules)
      .set({ isActive: next, updatedAt: new Date().toISOString() })
      .where(eq(promoRules.id, id))
      .run();
    const after = db.select().from(promoRules).where(eq(promoRules.id, id)).get()!;

    insertAuditLog({
      userId: getUserId(req),
      branchId,
      action: "PROMO_RULE_UPDATED",
      entityType: "promo_rule",
      entityId: id,
      oldValue: { is_active: existing.isActive === 1 },
      newValue: { is_active: next === 1 },
    });

    sendSuccess(res, { promo: serializePromo(db, after) });
  } catch (e) {
    console.error("[promos toggle]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.delete("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const id = Number.parseInt(req.params.id ?? "", 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid promo id.");
    return;
  }
  try {
    const db = getDb();
    const existing = db
      .select()
      .from(promoRules)
      .where(and(eq(promoRules.id, id), eq(promoRules.branchId, branchId)))
      .get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Promo rule not found.");
      return;
    }
    db.transaction((tx) => {
      tx.delete(promoRuleCategories).where(eq(promoRuleCategories.promoRuleId, id)).run();
      tx.delete(promoRuleItems).where(eq(promoRuleItems.promoRuleId, id)).run();
      tx.delete(promoRules).where(eq(promoRules.id, id)).run();
    });

    insertAuditLog({
      userId: getUserId(req),
      branchId,
      action: "PROMO_RULE_DELETED",
      entityType: "promo_rule",
      entityId: id,
      oldValue: { name: existing.name },
      newValue: null,
    });

    sendSuccess(res, { outcome: "deleted" });
  } catch (e) {
    console.error("[promos delete]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const promosRouter = router;
