import type { Router } from "express";
import { asc, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { additionalCharges, paymentModes, receipts } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";

const CHARGE_TYPES = new Set(["PERCENTAGE", "FLAT"]);
const APPLY_TO = new Set(["ALL", "DINE_IN", "TAKEAWAY", "DELIVERY"]);

export const attachBillingSettingsRoutes = (router: Router): void => {
  const canReadPaymentModes = (req: Parameters<typeof checkPermission>[0]): boolean => {
    const p = req.auth?.permissions ?? [];
    return p.includes("ACCESS_SETTINGS") || p.includes("CAN_MARK_ORDER_COMPLETED");
  };

  router.get("/payment-modes", (req, res) => {
    if (!canReadPaymentModes(req)) {
      sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
      return;
    }
    try {
      const db = getDb();
      const rows = db.select().from(paymentModes).orderBy(asc(paymentModes.sortOrder), asc(paymentModes.id)).all();
      sendSuccess(res, { paymentModes: rows });
    } catch (e) {
      console.error("[payment-modes/list]", e);
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });

  router.post("/payment-modes", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    try {
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
      if (!name) {
        sendError(res, 400, "VALIDATION_ERROR", "Payment mode name is required.");
        return;
      }

      const db = getDb();
      const maxRow = db.select({ m: sql<number>`coalesce(max(${paymentModes.sortOrder}), 0)` }).from(paymentModes).get();
      const nextOrder = (maxRow?.m ?? 0) + 1;

      const ins = db.insert(paymentModes).values({ name, isActive: 1, sortOrder: nextOrder }).run();
      const id = Number(ins.lastInsertRowid);
      const row = db.select().from(paymentModes).where(eq(paymentModes.id, id)).get();
      if (!row) {
        sendError(res, 500, "CREATE_FAILED", "Could not load payment mode.");
        return;
      }

      const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
      insertAuditLog({
        userId: Number.isFinite(userId) ? userId : null,
        action: "PAYMENT_MODE_CREATED",
        entityType: "payment_mode",
        entityId: id,
        oldValue: null,
        newValue: row,
      });

      sendSuccess(res, row);
    } catch (e) {
      console.error("[payment-modes/create]", e);
      const msg = e instanceof Error ? e.message : "";
      if (msg.includes("UNIQUE")) {
        sendError(res, 400, "DUPLICATE_NAME", "A payment mode with this name already exists.");
        return;
      }
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });

  router.put("/payment-modes/reorder", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    try {
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const ids = body.orderedIds;
      if (!Array.isArray(ids) || ids.some((x) => !Number.isInteger(Number(x)))) {
        sendError(res, 400, "VALIDATION_ERROR", "orderedIds must be an array of integers.");
        return;
      }
      const orderedIds = ids.map((x) => Number(x));
      const db = getDb();
      const existing = db.select({ id: paymentModes.id }).from(paymentModes).all().map((r) => r.id);
      if (orderedIds.length !== existing.length || !orderedIds.every((id) => existing.includes(id))) {
        sendError(res, 400, "VALIDATION_ERROR", "orderedIds must include every payment mode exactly once.");
        return;
      }

      const now = new Date().toISOString();
      let order = 1;
      for (const id of orderedIds) {
        db.update(paymentModes).set({ sortOrder: order, updatedAt: now }).where(eq(paymentModes.id, id)).run();
        order += 1;
      }

      const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
      insertAuditLog({
        userId: Number.isFinite(userId) ? userId : null,
        action: "PAYMENT_MODES_REORDERED",
        entityType: "payment_mode",
        entityId: null,
        oldValue: { previousOrder: existing },
        newValue: { orderedIds },
      });

      const rows = db.select().from(paymentModes).orderBy(asc(paymentModes.sortOrder), asc(paymentModes.id)).all();
      sendSuccess(res, { paymentModes: rows });
    } catch (e) {
      console.error("[payment-modes/reorder]", e);
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });

  router.put("/payment-modes/:id", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(id)) {
        sendError(res, 400, "INVALID_ID", "Invalid id.");
        return;
      }

      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const name = typeof body.name === "string" ? toDisplayName(body.name) : undefined;
      const isActiveRaw = body.is_active;
      const sortOrderRaw = body.sort_order;

      const db = getDb();
      const current = db.select().from(paymentModes).where(eq(paymentModes.id, id)).get();
      if (!current) {
        sendError(res, 404, "NOT_FOUND", "Payment mode not found.");
        return;
      }

      const patch: Partial<typeof paymentModes.$inferInsert> = {};
      const now = new Date().toISOString();

      if (name !== undefined) {
        if (!name) {
          sendError(res, 400, "VALIDATION_ERROR", "Name cannot be empty.");
          return;
        }
        patch.name = name;
      }
      if (isActiveRaw !== undefined) {
        const v = Number(isActiveRaw);
        if (v !== 0 && v !== 1) {
          sendError(res, 400, "VALIDATION_ERROR", "is_active must be 0 or 1.");
          return;
        }
        patch.isActive = v;
      }
      if (sortOrderRaw !== undefined) {
        const n = Number(sortOrderRaw);
        if (!Number.isInteger(n) || n < 0) {
          sendError(res, 400, "VALIDATION_ERROR", "sort_order must be a non-negative integer.");
          return;
        }
        patch.sortOrder = n;
      }

      if (Object.keys(patch).length === 0) {
        sendSuccess(res, current);
        return;
      }
      patch.updatedAt = now;
      db.update(paymentModes).set(patch).where(eq(paymentModes.id, id)).run();
      const updated = db.select().from(paymentModes).where(eq(paymentModes.id, id)).get();

      const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
      insertAuditLog({
        userId: Number.isFinite(userId) ? userId : null,
        action: "PAYMENT_MODE_UPDATED",
        entityType: "payment_mode",
        entityId: id,
        oldValue: current,
        newValue: updated,
      });

      sendSuccess(res, updated);
    } catch (e) {
      console.error("[payment-modes/update]", e);
      const msg = e instanceof Error ? e.message : "";
      if (msg.includes("UNIQUE")) {
        sendError(res, 400, "DUPLICATE_NAME", "A payment mode with this name already exists.");
        return;
      }
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });

  router.delete("/payment-modes/:id", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(id)) {
        sendError(res, 400, "INVALID_ID", "Invalid id.");
        return;
      }

      const db = getDb();
      const current = db.select().from(paymentModes).where(eq(paymentModes.id, id)).get();
      if (!current) {
        sendError(res, 404, "NOT_FOUND", "Payment mode not found.");
        return;
      }

      const ref = db
        .select({ id: receipts.id })
        .from(receipts)
        .where(eq(receipts.paymentModeId, id))
        .limit(1)
        .get();
      if (ref) {
        sendError(
          res,
          409,
          "PAYMENT_MODE_IN_USE",
          "This payment mode cannot be deleted because it has been used in existing receipts."
        );
        return;
      }

      db.delete(paymentModes).where(eq(paymentModes.id, id)).run();

      const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
      insertAuditLog({
        userId: Number.isFinite(userId) ? userId : null,
        action: "PAYMENT_MODE_DELETED",
        entityType: "payment_mode",
        entityId: id,
        oldValue: current,
        newValue: null,
      });

      sendSuccess(res, { ok: true });
    } catch (e) {
      console.error("[payment-modes/delete]", e);
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });

  const canReadAdditionalCharges = (req: Parameters<typeof checkPermission>[0]): boolean => {
    const p = req.auth?.permissions ?? [];
    return p.includes("ACCESS_SETTINGS") || p.includes("CAN_MARK_ORDER_COMPLETED");
  };

  router.get("/additional-charges", (req, res) => {
    if (!canReadAdditionalCharges(req)) {
      sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
      return;
    }
    try {
      const db = getDb();
      const rows = db.select().from(additionalCharges).orderBy(asc(additionalCharges.name)).all();
      sendSuccess(res, { additionalCharges: rows });
    } catch (e) {
      console.error("[additional-charges/list]", e);
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });

  router.post("/additional-charges", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    try {
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
      const chargeType = typeof body.charge_type === "string" ? body.charge_type : "";
      const value = Number(body.value);
      const applyTo = typeof body.apply_to === "string" ? body.apply_to : "ALL";
      const isActive = body.is_active === undefined ? 1 : Number(body.is_active);

      if (!name || !CHARGE_TYPES.has(chargeType)) {
        sendError(res, 400, "VALIDATION_ERROR", "Valid name and charge_type are required.");
        return;
      }
      if (!APPLY_TO.has(applyTo)) {
        sendError(res, 400, "VALIDATION_ERROR", "Invalid apply_to.");
        return;
      }
      if (!Number.isInteger(value) || value <= 0) {
        sendError(res, 400, "VALIDATION_ERROR", "value must be greater than zero (stored ×100).");
        return;
      }
      if (chargeType === "PERCENTAGE" && value > 10000) {
        sendError(res, 400, "VALIDATION_ERROR", "Percentage cannot exceed 100%.");
        return;
      }
      if (isActive !== 0 && isActive !== 1) {
        sendError(res, 400, "VALIDATION_ERROR", "is_active must be 0 or 1.");
        return;
      }

      const db = getDb();
      const ins = db
        .insert(additionalCharges)
        .values({
          name,
          chargeType,
          value,
          applyTo,
          isActive,
        })
        .run();
      const newId = Number(ins.lastInsertRowid);
      const row = db.select().from(additionalCharges).where(eq(additionalCharges.id, newId)).get();
      if (!row) {
        sendError(res, 500, "CREATE_FAILED", "Could not load charge.");
        return;
      }

      const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
      insertAuditLog({
        userId: Number.isFinite(userId) ? userId : null,
        action: "ADDITIONAL_CHARGE_CREATED",
        entityType: "additional_charge",
        entityId: newId,
        oldValue: null,
        newValue: row,
      });

      sendSuccess(res, row);
    } catch (e) {
      console.error("[additional-charges/create]", e);
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });

  router.put("/additional-charges/:id", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(id)) {
        sendError(res, 400, "INVALID_ID", "Invalid id.");
        return;
      }

      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const db = getDb();
      const current = db.select().from(additionalCharges).where(eq(additionalCharges.id, id)).get();
      if (!current) {
        sendError(res, 404, "NOT_FOUND", "Charge not found.");
        return;
      }

      const patch: Partial<typeof additionalCharges.$inferInsert> = {};
      const now = new Date().toISOString();

      if (typeof body.name === "string") {
        const n = toDisplayName(body.name);
        if (!n) {
          sendError(res, 400, "VALIDATION_ERROR", "Name cannot be empty.");
          return;
        }
        patch.name = n;
      }
      if (typeof body.charge_type === "string") {
        if (!CHARGE_TYPES.has(body.charge_type)) {
          sendError(res, 400, "VALIDATION_ERROR", "Invalid charge_type.");
          return;
        }
        patch.chargeType = body.charge_type;
      }
      if (body.value !== undefined) {
        const v = Number(body.value);
        if (!Number.isInteger(v) || v <= 0) {
          sendError(res, 400, "VALIDATION_ERROR", "value must be greater than zero.");
          return;
        }
        const effectiveType = patch.chargeType ?? current.chargeType;
        if (effectiveType === "PERCENTAGE" && v > 10000) {
          sendError(res, 400, "VALIDATION_ERROR", "Percentage cannot exceed 100%.");
          return;
        }
        patch.value = v;
      }
      if (typeof body.apply_to === "string") {
        if (!APPLY_TO.has(body.apply_to)) {
          sendError(res, 400, "VALIDATION_ERROR", "Invalid apply_to.");
          return;
        }
        patch.applyTo = body.apply_to;
      }
      if (body.is_active !== undefined) {
        const a = Number(body.is_active);
        if (a !== 0 && a !== 1) {
          sendError(res, 400, "VALIDATION_ERROR", "is_active must be 0 or 1.");
          return;
        }
        patch.isActive = a;
      }

      if (Object.keys(patch).length === 0) {
        sendSuccess(res, current);
        return;
      }
      patch.updatedAt = now;
      db.update(additionalCharges).set(patch).where(eq(additionalCharges.id, id)).run();
      const updated = db.select().from(additionalCharges).where(eq(additionalCharges.id, id)).get();

      const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
      insertAuditLog({
        userId: Number.isFinite(userId) ? userId : null,
        action: "ADDITIONAL_CHARGE_UPDATED",
        entityType: "additional_charge",
        entityId: id,
        oldValue: current,
        newValue: updated,
      });

      sendSuccess(res, updated);
    } catch (e) {
      console.error("[additional-charges/update]", e);
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });

  router.delete("/additional-charges/:id", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(id)) {
        sendError(res, 400, "INVALID_ID", "Invalid id.");
        return;
      }

      const db = getDb();
      const current = db.select().from(additionalCharges).where(eq(additionalCharges.id, id)).get();
      if (!current) {
        sendError(res, 404, "NOT_FOUND", "Charge not found.");
        return;
      }

      db.delete(additionalCharges).where(eq(additionalCharges.id, id)).run();

      const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
      insertAuditLog({
        userId: Number.isFinite(userId) ? userId : null,
        action: "ADDITIONAL_CHARGE_DELETED",
        entityType: "additional_charge",
        entityId: id,
        oldValue: current,
        newValue: null,
      });

      sendSuccess(res, { ok: true });
    } catch (e) {
      console.error("[additional-charges/delete]", e);
      sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
    }
  });
};
