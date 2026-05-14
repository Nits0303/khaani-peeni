import { randomUUID } from "node:crypto";
import { Router } from "express";
import { and, count, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { getDb } from "../db";
import { branches, orders, receipts, rolePermissions, roles, users } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import type { AuthPayload } from "../types/express";

const router = Router();
const DEFAULT_ROLE_SEED = [
  {
    name: "Admin",
    roleKey: "ADMIN",
    permissions: [
      "ACCESS_DASHBOARD",
      "ACCESS_ORDERS",
      "ACCESS_MENU",
      "ACCESS_STOCK",
      "ACCESS_RECEIPTS",
      "ACCESS_ANALYTICS",
      "ACCESS_SETTINGS",
      "CAN_CREATE_ORDER",
      "CAN_EDIT_ORDER",
      "CAN_CANCEL_ORDER",
      "CAN_MARK_ORDER_COMPLETED",
      "CAN_SEND_KOT",
      "CAN_REOPEN_BILLED_ORDER",
      "CAN_REFUND_RECEIPT",
      "CAN_VOID_RECEIPT",
      "CAN_PRINT_INVOICE",
      "CAN_LOG_WASTAGE",
      "CAN_ADD_STOCK",
      "CAN_MANAGE_STAFF",
      "CAN_MANAGE_ROLES",
      "CAN_CONFIGURE_SETTINGS",
      "CAN_MANAGE_STAFF_ATTENDANCE",
      "CAN_MANAGE_LEAVE_REQUESTS",
      "CAN_CREATE_WARNING",
      "CAN_MANAGE_TABLES",
      "CAN_MANAGE_NOTICES",
      "CAN_VIEW_AUDIT_LOGS",
      "CAN_MERGE_TABLES",
      "CAN_MANAGE_KITCHENS",
    ],
  },
  {
    name: "Cashier",
    roleKey: "CASHIER",
    permissions: [
      "ACCESS_DASHBOARD",
      "ACCESS_ORDERS",
      "ACCESS_RECEIPTS",
      "CAN_CREATE_ORDER",
      "CAN_EDIT_ORDER",
      "CAN_CANCEL_ORDER",
      "CAN_MARK_ORDER_COMPLETED",
      "CAN_SEND_KOT",
      "CAN_PRINT_INVOICE",
    ],
  },
  {
    name: "Waiter",
    roleKey: "WAITER",
    permissions: ["ACCESS_ORDERS", "CAN_CREATE_ORDER", "CAN_EDIT_ORDER", "CAN_MARK_ORDER_COMPLETED", "CAN_SEND_KOT", "CAN_MERGE_TABLES"],
  },
  { name: "Kitchen Staff", roleKey: "KITCHEN_STAFF", permissions: ["ACCESS_ORDERS", "CAN_LOG_WASTAGE"] },
  {
    name: "Manager",
    roleKey: "MANAGER",
    permissions: [
      "ACCESS_DASHBOARD",
      "ACCESS_ORDERS",
      "ACCESS_RECEIPTS",
      "ACCESS_SETTINGS",
      "CAN_CREATE_ORDER",
      "CAN_EDIT_ORDER",
      "CAN_CANCEL_ORDER",
      "CAN_MARK_ORDER_COMPLETED",
      "CAN_SEND_KOT",
      "CAN_PRINT_INVOICE",
      "CAN_MANAGE_STAFF",
      "CAN_MANAGE_ROLES",
      "CAN_MANAGE_STAFF_ATTENDANCE",
      "CAN_MANAGE_LEAVE_REQUESTS",
      "CAN_CREATE_WARNING",
      "CAN_MANAGE_TABLES",
      "CAN_MANAGE_NOTICES",
      "CAN_VIEW_AUDIT_LOGS",
      "CAN_MERGE_TABLES",
      "CAN_MANAGE_KITCHENS",
    ],
  },
] as const;

const seedDefaultRolesForBranch = (branchId: string): void => {
  const db = getDb();
  for (const def of DEFAULT_ROLE_SEED) {
    const existing = db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.branchId, branchId), eq(roles.roleKey, def.roleKey)))
      .get();
    const roleId =
      existing?.id ??
      Number(
        db
          .insert(roles)
          .values({ name: def.name, branchId, roleKey: def.roleKey, isDefault: 1, createdAt: new Date().toISOString() })
          .run().lastInsertRowid
      );
    for (const permission of def.permissions) {
      const hasPerm = db
        .select({ id: rolePermissions.id })
        .from(rolePermissions)
        .where(and(eq(rolePermissions.roleId, roleId), eq(rolePermissions.permission, permission)))
        .get();
      if (!hasPerm) {
        db.insert(rolePermissions).values({ roleId, branchId, permission, granted: 1 }).run();
      }
    }
  }
};

const getUserId = (auth?: AuthPayload): number | null => {
  const n = auth?.sub ? Number.parseInt(auth.sub, 10) : NaN;
  return Number.isInteger(n) ? n : null;
};

const ensureSuperAdmin = (auth?: AuthPayload): number | null => {
  const userId = getUserId(auth);
  if (userId == null) {
    return null;
  }
  const row = getDb().select({ isSuperAdmin: users.isSuperAdmin }).from(users).where(eq(users.id, userId)).get();
  if (!row || row.isSuperAdmin !== 1) {
    return null;
  }
  return userId;
};

router.get("/", (req, res) => {
  const userId = ensureSuperAdmin(req.auth as AuthPayload | undefined);
  if (userId == null) {
    sendError(res, 403, "FORBIDDEN", "This action is only available to the system administrator.");
    return;
  }
  const db = getDb();
  const list = db
    .select({
      id: branches.id,
      name: branches.name,
      code: branches.code,
      address: branches.address,
      phone: branches.phone,
      email: branches.email,
      targetSales: branches.targetSales,
      isActive: branches.isActive,
      createdAt: branches.createdAt,
      updatedAt: branches.updatedAt,
    })
    .from(branches)
    .all();
  const withStats = list.map((b) => ({
    ...b,
    staff_count: Number(db.select({ c: count() }).from(users).where(eq(users.branchId, b.id)).get()?.c ?? 0),
    receipt_count: Number(db.select({ c: count() }).from(receipts).where(eq(receipts.branchId, b.id)).get()?.c ?? 0),
  }));
  sendSuccess(res, { branches: withStats });
});

router.post("/", (req, res) => {
  const userId = ensureSuperAdmin(req.auth as AuthPayload | undefined);
  if (userId == null) {
    sendError(res, 403, "FORBIDDEN", "This action is only available to the system administrator.");
    return;
  }
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const codeRaw = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  const code = codeRaw.toUpperCase();
  if (!name || !code) {
    sendError(res, 400, "VALIDATION_ERROR", "Branch name and code are required.");
    return;
  }
  if (!/^[A-Z0-9]{2,6}$/.test(code)) {
    sendError(res, 400, "VALIDATION_ERROR", "Branch code must be 2 to 6 uppercase letters or numbers.");
    return;
  }
  const db = getDb();
  const exists = db.select({ id: branches.id }).from(branches).where(eq(branches.code, code)).get();
  if (exists) {
    sendError(res, 409, "DUPLICATE_CODE", "Branch code already exists.");
    return;
  }
  const id = randomUUID();
  const now = new Date().toISOString();
  const targetSalesRaw = Number(req.body?.target_sales ?? 0);
  const targetSales = Number.isFinite(targetSalesRaw) ? Math.max(0, Math.trunc(targetSalesRaw)) : 0;
  db.insert(branches)
    .values({
      id,
      name,
      code,
      address: typeof req.body?.address === "string" ? req.body.address.trim() : null,
      phone: typeof req.body?.phone === "string" ? req.body.phone.trim() : null,
      email: typeof req.body?.email === "string" ? req.body.email.trim() : null,
      targetSales,
      isActive: 1,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  seedDefaultRolesForBranch(id);
  insertAuditLog({
    userId,
    branchId: id,
    action: "BRANCH_CREATED",
    entityType: "branch",
    entityId: null,
    oldValue: null,
    newValue: { id, name, code, targetSales },
  });
  sendSuccess(res, { branch: { id, name, code, target_sales: targetSales, is_active: 1 } });
});

router.put("/:id", (req, res) => {
  const userId = ensureSuperAdmin(req.auth as AuthPayload | undefined);
  if (userId == null) {
    sendError(res, 403, "FORBIDDEN", "This action is only available to the system administrator.");
    return;
  }
  const id = String(req.params.id ?? "").trim();
  const db = getDb();
  const cur = db.select().from(branches).where(eq(branches.id, id)).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Branch not found.");
    return;
  }
  const patch: Partial<typeof branches.$inferInsert> = { updatedAt: new Date().toISOString() };
  if (typeof req.body?.name === "string" && req.body.name.trim()) {
    patch.name = req.body.name.trim();
  }
  if (typeof req.body?.code === "string" && req.body.code.trim()) {
    const code = req.body.code.trim().toUpperCase();
    if (!/^[A-Z0-9]{2,6}$/.test(code)) {
      sendError(res, 400, "VALIDATION_ERROR", "Branch code must be 2 to 6 uppercase letters or numbers.");
      return;
    }
    const dup = db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.code, code), sql`${branches.id} <> ${id}`))
      .get();
    if (dup) {
      sendError(res, 409, "DUPLICATE_CODE", "Branch code already exists.");
      return;
    }
    patch.code = code;
  }
  if (req.body?.address !== undefined) {
    patch.address = typeof req.body.address === "string" ? req.body.address.trim() : null;
  }
  if (req.body?.phone !== undefined) {
    patch.phone = typeof req.body.phone === "string" ? req.body.phone.trim() : null;
  }
  if (req.body?.email !== undefined) {
    patch.email = typeof req.body.email === "string" ? req.body.email.trim() : null;
  }
  if (req.body?.target_sales !== undefined) {
    const raw = Number(req.body.target_sales);
    patch.targetSales = Number.isFinite(raw) ? Math.max(0, Math.trunc(raw)) : cur.targetSales;
  }
  db.update(branches).set(patch).where(eq(branches.id, id)).run();
  insertAuditLog({
    userId,
    branchId: id,
    action: "BRANCH_UPDATED",
    entityType: "branch",
    entityId: null,
    oldValue: cur,
    newValue: patch,
  });
  sendSuccess(res, { ok: true });
});

router.put("/:id/activate", (req, res) => {
  const userId = ensureSuperAdmin(req.auth as AuthPayload | undefined);
  if (userId == null) {
    sendError(res, 403, "FORBIDDEN", "This action is only available to the system administrator.");
    return;
  }
  const id = String(req.params.id ?? "").trim();
  const db = getDb();
  const cur = db.select().from(branches).where(eq(branches.id, id)).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Branch not found.");
    return;
  }
  db.update(branches).set({ isActive: 1, updatedAt: new Date().toISOString() }).where(eq(branches.id, id)).run();
  insertAuditLog({ userId, branchId: id, action: "BRANCH_ACTIVATED", entityType: "branch", entityId: null, oldValue: { isActive: cur.isActive }, newValue: { isActive: 1 } });
  sendSuccess(res, { ok: true });
});

router.put("/:id/deactivate", (req, res) => {
  const userId = ensureSuperAdmin(req.auth as AuthPayload | undefined);
  if (userId == null) {
    sendError(res, 403, "FORBIDDEN", "This action is only available to the system administrator.");
    return;
  }
  const id = String(req.params.id ?? "").trim();
  const db = getDb();
  const cur = db.select().from(branches).where(eq(branches.id, id)).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Branch not found.");
    return;
  }
  const activeOrders = Number(
    db
      .select({ c: count() })
      .from(orders)
      .where(and(eq(orders.branchId, id), inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED"])))
      .get()?.c ?? 0
  );
  const unpaidReceipts = Number(
    db
      .select({ c: count() })
      .from(receipts)
      .where(and(eq(receipts.branchId, id), eq(receipts.paymentStatus, "NOT_PAID")))
      .get()?.c ?? 0
  );
  if (activeOrders > 0 || unpaidReceipts > 0) {
    sendError(
      res,
      400,
      "BRANCH_HAS_PENDING_OPERATIONS",
      `This branch cannot be deactivated because it has ${activeOrders} active orders and ${unpaidReceipts} unpaid receipts. Please resolve them before deactivating.`
    );
    return;
  }
  db.update(branches).set({ isActive: 0, updatedAt: new Date().toISOString() }).where(eq(branches.id, id)).run();
  insertAuditLog({ userId, branchId: id, action: "BRANCH_DEACTIVATED", entityType: "branch", entityId: null, oldValue: { isActive: cur.isActive }, newValue: { isActive: 0 } });
  sendSuccess(res, { ok: true });
});

router.delete("/:id", (req, res) => {
  const userId = ensureSuperAdmin(req.auth as AuthPayload | undefined);
  if (userId == null) {
    sendError(res, 403, "FORBIDDEN", "This action is only available to the system administrator.");
    return;
  }
  const id = String(req.params.id ?? "").trim();
  const activeContextBranchId = req.auth?.branchId ? String(req.auth.branchId).trim() : null;
  if (activeContextBranchId && activeContextBranchId === id) {
    sendError(res, 400, "BRANCH_ACTIVE_CONTEXT", "You cannot delete the branch currently active in your session context.");
    return;
  }
  const db = getDb();
  const cur = db.select().from(branches).where(eq(branches.id, id)).get();
  if (!cur) {
    sendError(res, 404, "NOT_FOUND", "Branch not found.");
    return;
  }
  const receiptCount = Number(
    db
      .select({ c: count() })
      .from(receipts)
      .where(eq(receipts.branchId, id))
      .get()?.c ?? 0
  );
  if (receiptCount > 0) {
    sendError(
      res,
      400,
      "BRANCH_HAS_RECEIPTS",
      "This branch has receipts and cannot be deleted. Please deactivate it instead."
    );
    return;
  }
  db.delete(branches).where(eq(branches.id, id)).run();
  insertAuditLog({
    userId,
    branchId: id,
    action: "BRANCH_DELETED",
    entityType: "branch",
    entityId: null,
    oldValue: cur,
    newValue: null,
  });
  sendSuccess(res, { ok: true });
});

router.get("/:id/check-code", (req, res) => {
  const codeRaw = typeof req.query.code === "string" ? req.query.code.trim().toUpperCase() : "";
  if (!codeRaw) {
    sendError(res, 400, "VALIDATION_ERROR", "Code is required.");
    return;
  }
  const id = String(req.params.id ?? "").trim();
  const db = getDb();
  const taken = db
    .select({ id: branches.id })
    .from(branches)
    .where(and(eq(branches.code, codeRaw), id ? sql`${branches.id} <> ${id}` : sql`1=1`))
    .get();
  sendSuccess(res, { available: !taken });
});

router.get("/analytics", (req, res) => {
  const userId = ensureSuperAdmin(req.auth as AuthPayload | undefined);
  if (userId == null) {
    sendError(res, 403, "FORBIDDEN", "This action is only available to the system administrator.");
    return;
  }
  const dateFrom = typeof req.query.date_from === "string" ? req.query.date_from : null;
  const dateTo = typeof req.query.date_to === "string" ? req.query.date_to : null;
  const db = getDb();
  const list = db.select().from(branches).all();
  const rows = list.map((b) => {
    const where = [
      eq(receipts.branchId, b.id),
      eq(receipts.status, "LOCKED"),
      eq(receipts.paymentStatus, "PAID"),
      dateFrom ? gte(receipts.createdAt, dateFrom) : undefined,
      dateTo ? lte(receipts.createdAt, dateTo) : undefined,
    ].filter(Boolean) as ReturnType<typeof eq>[];
    const sales = Number(
      db.select({ s: sql<number>`coalesce(sum(${receipts.totalAmount}),0)` }).from(receipts).where(and(...where)).get()?.s ?? 0
    );
    const orderCount = Number(
      db.select({ c: count() }).from(orders).where(and(eq(orders.branchId, b.id), eq(orders.status, "BILLED"))).get()?.c ?? 0
    );
    return {
      branch_id: b.id,
      branch_name: b.name,
      branch_code: b.code,
      total_orders: orderCount,
      total_sales: sales,
      target_sales: b.targetSales,
      goal_reached: sales >= b.targetSales,
    };
  });
  sendSuccess(res, { rows });
});

export const branchesRouter = router;
