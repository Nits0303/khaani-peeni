import type { Router } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../db";
import { roles } from "../db/schema/auth";
import { notificationBatchConfig, notificationPreferences } from "../db/schema/notification-preferences";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";
import {
  DEFAULT_ROLE_KEYS,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_TYPES,
  type NotificationPreferenceType,
} from "../lib/notification-types";
import {
  getNotificationBatchConfig,
  invalidateNotificationBatchConfigCache,
  invalidateNotificationPreferencesCache,
} from "../lib/notification-preferences-cache";

const requireBranchId = (
  req: { branch?: { id?: string } | null },
  res: Parameters<typeof sendError>[0]
): string | null => {
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return branchId;
};

export const attachNotificationSettingsRoutes = (router: Router): void => {
  router.get("/notification-preferences", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_SETTINGS")) {
      return;
    }
    const branchId = requireBranchId(req, res);
    if (!branchId) {
      return;
    }
    const db = getDb();
    const roleRows = db
      .select()
      .from(roles)
      .where(and(eq(roles.branchId, branchId), inArray(roles.roleKey, [...DEFAULT_ROLE_KEYS])))
      .all()
      .filter((r): r is typeof r & { roleKey: string } =>
        Boolean(r.roleKey && (DEFAULT_ROLE_KEYS as readonly string[]).includes(r.roleKey))
      )
      .sort(
        (a, b) =>
          DEFAULT_ROLE_KEYS.indexOf(a.roleKey as (typeof DEFAULT_ROLE_KEYS)[number]) -
          DEFAULT_ROLE_KEYS.indexOf(b.roleKey as (typeof DEFAULT_ROLE_KEYS)[number])
      );

    const prefRows = db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.branchId, branchId))
      .all();

    const byRole: Record<string, Record<string, boolean>> = {};
    for (const role of roleRows) {
      const map: Record<string, boolean> = {};
      for (const t of NOTIFICATION_TYPES) {
        map[t] = true;
      }
      byRole[String(role.id)] = map;
    }
    for (const row of prefRows) {
      const roleMap = byRole[String(row.roleId)];
      if (roleMap) {
        roleMap[row.notificationType] = row.isEnabled === 1;
      }
    }

    const batch = getNotificationBatchConfig(branchId);

    sendSuccess(res, {
      roles: roleRows.map((r) => ({
        id: r.id,
        name: r.name,
        role_key: r.roleKey,
      })),
      preferences_by_role: byRole,
      categories: NOTIFICATION_CATEGORIES,
      batch_config: batch,
    });
  });

  router.put("/notification-preferences", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    const branchId = requireBranchId(req, res);
    if (!branchId) {
      return;
    }
    const body = req.body as Record<string, unknown>;
    const roleId = typeof body.role_id === "number" ? body.role_id : Number.parseInt(String(body.role_id ?? ""), 10);
    const notificationType = typeof body.notification_type === "string" ? body.notification_type.trim() : "";
    const isEnabled = body.is_enabled === true || body.is_enabled === 1 || body.is_enabled === "1";

    if (!Number.isInteger(roleId) || !NOTIFICATION_TYPES.includes(notificationType as NotificationPreferenceType)) {
      sendError(res, 400, "VALIDATION_ERROR", "role_id and notification_type are required.");
      return;
    }

    const db = getDb();
    const roleRow = db
      .select()
      .from(roles)
      .where(and(eq(roles.id, roleId), eq(roles.branchId, branchId)))
      .get();
    if (!roleRow) {
      sendError(res, 404, "ROLE_NOT_FOUND", "Role not found for this branch.");
      return;
    }

    const existing = db
      .select()
      .from(notificationPreferences)
      .where(
        and(
          eq(notificationPreferences.branchId, branchId),
          eq(notificationPreferences.roleId, roleId),
          eq(notificationPreferences.notificationType, notificationType)
        )
      )
      .get();

    const oldEnabled = existing ? existing.isEnabled === 1 : true;

    db.insert(notificationPreferences)
      .values({
        branchId,
        roleId,
        notificationType,
        isEnabled: isEnabled ? 1 : 0,
      })
      .onConflictDoUpdate({
        target: [
          notificationPreferences.branchId,
          notificationPreferences.roleId,
          notificationPreferences.notificationType,
        ],
        set: { isEnabled: isEnabled ? 1 : 0 },
      })
      .run();

    invalidateNotificationPreferencesCache(branchId);

    insertAuditLog({
      userId: (req as { auth?: { userId?: number } }).auth?.userId ?? null,
      branchId,
      action: "NOTIFICATION_PREFERENCE_UPDATED",
      entityType: "notification_preference",
      entityId: roleId,
      oldValue: {
        role_name: roleRow.name,
        notification_type: notificationType,
        is_enabled: oldEnabled,
      },
      newValue: {
        role_name: roleRow.name,
        notification_type: notificationType,
        is_enabled: isEnabled,
      },
    });

    sendSuccess(res, {
      role_id: roleId,
      notification_type: notificationType,
      is_enabled: isEnabled,
    });
  });

  router.get("/notification-batch-config", (req, res) => {
    if (!checkPermission(req, res, "ACCESS_SETTINGS")) {
      return;
    }
    const branchId = requireBranchId(req, res);
    if (!branchId) {
      return;
    }
    sendSuccess(res, getNotificationBatchConfig(branchId));
  });

  router.put("/notification-batch-config", (req, res) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    const branchId = requireBranchId(req, res);
    if (!branchId) {
      return;
    }
    const body = req.body as Record<string, unknown>;
    const enabled =
      body.stock_batching_enabled === true ||
      body.stock_batching_enabled === 1 ||
      body.stock_batching_enabled === "1";
    let interval =
      typeof body.stock_batch_interval_minutes === "number"
        ? body.stock_batch_interval_minutes
        : Number.parseInt(String(body.stock_batch_interval_minutes ?? "30"), 10);
    if (!Number.isFinite(interval)) {
      interval = 30;
    }
    interval = Math.min(120, Math.max(5, Math.round(interval / 5) * 5));

    const db = getDb();
    const existing = db
      .select()
      .from(notificationBatchConfig)
      .where(eq(notificationBatchConfig.branchId, branchId))
      .get();

    const oldConfig = existing
      ? {
          stock_batching_enabled: existing.stockBatchingEnabled === 1,
          stock_batch_interval_minutes: existing.stockBatchIntervalMinutes,
        }
      : { stock_batching_enabled: false, stock_batch_interval_minutes: 30 };

    db.insert(notificationBatchConfig)
      .values({
        branchId,
        stockBatchingEnabled: enabled ? 1 : 0,
        stockBatchIntervalMinutes: interval,
        updatedAt: new Date().toISOString(),
      })
      .onConflictDoUpdate({
        target: notificationBatchConfig.branchId,
        set: {
          stockBatchingEnabled: enabled ? 1 : 0,
          stockBatchIntervalMinutes: interval,
          updatedAt: new Date().toISOString(),
        },
      })
      .run();

    invalidateNotificationBatchConfigCache(branchId);

    insertAuditLog({
      userId: (req as { auth?: { userId?: number } }).auth?.userId ?? null,
      branchId,
      action: "NOTIFICATION_BATCH_CONFIG_UPDATED",
      entityType: "notification_batch_config",
      entityId: null,
      oldValue: oldConfig,
      newValue: {
        stock_batching_enabled: enabled,
        stock_batch_interval_minutes: interval,
      },
    });

    sendSuccess(res, {
      stock_batching_enabled: enabled,
      stock_batch_interval_minutes: interval,
    });
  });
};
