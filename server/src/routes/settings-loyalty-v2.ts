import type { Request, Router } from "express";
import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { loyaltyConfig } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";

interface LoyaltyConfigPayload {
  branch_id: string;
  is_enabled: boolean;
  /** How many points the customer earns per `earn_per_amount` paise spent. */
  earn_points: number;
  /** Threshold in paise (1000 = ₹10). */
  earn_per_amount: number;
  updated_at: string | null;
}

const DEFAULTS = {
  is_enabled: false,
  earn_points: 1,
  earn_per_amount: 1000,
};

const requireBranchId = (req: Request, res: Parameters<typeof sendError>[0]): string | null => {
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return branchId;
};

const serializeRow = (
  branchId: string,
  row: typeof loyaltyConfig.$inferSelect | null
): LoyaltyConfigPayload => {
  if (!row) {
    return {
      branch_id: branchId,
      is_enabled: DEFAULTS.is_enabled,
      earn_points: DEFAULTS.earn_points,
      earn_per_amount: DEFAULTS.earn_per_amount,
      updated_at: null,
    };
  }
  return {
    branch_id: row.branchId,
    is_enabled: row.isEnabled === 1,
    earn_points: row.earnPoints,
    earn_per_amount: row.earnPerAmount,
    updated_at: row.updatedAt,
  };
};

/**
 * Sprint 24 (revision) — branch-scoped loyalty configuration. Replaces the per-branch
 * `loyalty_config` from the original Sprint 24 with a simpler shape: just an enabled flag
 * and the earn-rate parameters. Tier discounts, scope migration, and benefit-type toggles
 * are no longer part of the loyalty system — those concerns live in the new Discounts
 * subtype system instead.
 */
export const attachLoyaltyConfigRoutes = (router: Router): void => {
  router.get("/loyalty-config", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_SETTINGS")) {
      return;
    }
    const branchId = requireBranchId(req, res);
    if (!branchId) {
      return;
    }
    try {
      const db = getDb();
      const row = db
        .select()
        .from(loyaltyConfig)
        .where(eq(loyaltyConfig.branchId, branchId))
        .get();
      sendSuccess(res, serializeRow(branchId, row ?? null));
    } catch (e) {
      console.error("[settings/loyalty-config get]", e);
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });

  /**
   * UPSERT — first save creates the row, subsequent saves update it. Without UPSERT
   * semantics, a brand-new branch would silently fall through a plain UPDATE and the row
   * would never appear (per spec Part 8).
   */
  router.put("/loyalty-config", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    const branchId = requireBranchId(req, res);
    if (!branchId) {
      return;
    }
    try {
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};

      const isEnabledRaw = body.is_enabled;
      const isEnabled =
        typeof isEnabledRaw === "boolean"
          ? isEnabledRaw
          : isEnabledRaw === 1 || isEnabledRaw === "1" || isEnabledRaw === "true";

      const earnPointsRaw = body.earn_points;
      const earnPoints =
        typeof earnPointsRaw === "number"
          ? earnPointsRaw
          : Number.parseInt(String(earnPointsRaw ?? DEFAULTS.earn_points), 10);
      if (!Number.isFinite(earnPoints) || earnPoints < 1) {
        sendError(res, 400, "INVALID_EARN_POINTS", "Earn points must be a positive integer.");
        return;
      }

      const earnPerAmountRaw = body.earn_per_amount;
      const earnPerAmount =
        typeof earnPerAmountRaw === "number"
          ? earnPerAmountRaw
          : Number.parseInt(String(earnPerAmountRaw ?? DEFAULTS.earn_per_amount), 10);
      if (!Number.isFinite(earnPerAmount) || earnPerAmount < 1) {
        sendError(
          res,
          400,
          "INVALID_EARN_PER_AMOUNT",
          "Earn-per-amount threshold must be a positive integer (paise)."
        );
        return;
      }

      const db = getDb();
      const nowIso = new Date().toISOString();

      // Atomic UPSERT keyed on the unique `branch_id` index so the row is guaranteed
      // to exist after this call returns. The previous SELECT-then-INSERT/UPDATE
      // dance left a tiny window where two concurrent saves on the same branch could
      // both observe "no row" and only one INSERT would succeed (the other failing
      // silently because the unique constraint would reject it). The
      // `onConflictDoUpdate` form turns the whole thing into a single statement.
      const result = db.transaction((tx) => {
        const existing = tx
          .select()
          .from(loyaltyConfig)
          .where(eq(loyaltyConfig.branchId, branchId))
          .get();
        const oldSerialized = serializeRow(branchId, existing ?? null);

        tx.insert(loyaltyConfig)
          .values({
            branchId,
            isEnabled: isEnabled ? 1 : 0,
            earnPoints,
            earnPerAmount,
            updatedAt: nowIso,
          })
          .onConflictDoUpdate({
            target: loyaltyConfig.branchId,
            set: {
              isEnabled: isEnabled ? 1 : 0,
              earnPoints,
              earnPerAmount,
              updatedAt: nowIso,
            },
          })
          .run();

        const updated = tx
          .select()
          .from(loyaltyConfig)
          .where(eq(loyaltyConfig.branchId, branchId))
          .get();
        return {
          oldSerialized,
          serialized: serializeRow(branchId, updated ?? null),
          updatedId: updated?.id ?? null,
        };
      });

      const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
      insertAuditLog({
        userId: Number.isFinite(userId) ? userId : null,
        branchId,
        action: "LOYALTY_CONFIG_UPDATED",
        entityType: "loyalty_config",
        entityId: result.updatedId,
        oldValue: result.oldSerialized,
        newValue: result.serialized,
      });

      sendSuccess(res, result.serialized);
    } catch (e) {
      console.error("[settings/loyalty-config put]", e);
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });
};
