import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { roles } from "../db/schema/auth";
import { notificationBatchConfig, notificationPreferences } from "../db/schema/notification-preferences";
import { NOTIFICATION_TYPES, socketEventToPreferenceType } from "./notification-types";
import { refreshStockBatchTimerForBranch } from "./stock-alert-batcher";

type PrefMap = Map<number, Map<string, boolean>>;

const prefCache = new Map<string, PrefMap>();
const batchConfigCache = new Map<
  string,
  { stock_batching_enabled: boolean; stock_batch_interval_minutes: number }
>();

const buildPrefMapForBranch = (branchId: string): PrefMap => {
  const db = getDb();
  const rows = db
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.branchId, branchId))
    .all();
  const map: PrefMap = new Map();
  for (const row of rows) {
    let roleMap = map.get(row.roleId);
    if (!roleMap) {
      roleMap = new Map();
      map.set(row.roleId, roleMap);
    }
    roleMap.set(row.notificationType, row.isEnabled === 1);
  }
  return map;
};

export const invalidateNotificationPreferencesCache = (branchId: string): void => {
  prefCache.delete(branchId);
};

export const invalidateNotificationBatchConfigCache = (branchId: string): void => {
  batchConfigCache.delete(branchId);
  refreshStockBatchTimerForBranch(branchId);
};

const getPrefMap = (branchId: string): PrefMap => {
  let map = prefCache.get(branchId);
  if (!map) {
    map = buildPrefMapForBranch(branchId);
    prefCache.set(branchId, map);
  }
  return map;
};

/** Missing row defaults to enabled (preserves legacy behaviour after seed). */
export const isNotificationEnabledForRole = (
  branchId: string,
  roleId: number,
  notificationType: string
): boolean => {
  const roleMap = getPrefMap(branchId).get(roleId);
  if (!roleMap) {
    return true;
  }
  const v = roleMap.get(notificationType);
  return v === undefined ? true : v;
};

export const isSocketEventEnabledForRole = (
  branchId: string,
  roleId: number,
  eventName: string
): boolean => {
  const prefType = socketEventToPreferenceType(eventName);
  return isNotificationEnabledForRole(branchId, roleId, prefType);
};

export const getNotificationBatchConfig = (
  branchId: string
): { stock_batching_enabled: boolean; stock_batch_interval_minutes: number } => {
  let cfg = batchConfigCache.get(branchId);
  if (cfg) {
    return cfg;
  }
  const db = getDb();
  const row = db
    .select()
    .from(notificationBatchConfig)
    .where(eq(notificationBatchConfig.branchId, branchId))
    .get();
  cfg = {
    stock_batching_enabled: (row?.stockBatchingEnabled ?? 0) === 1,
    stock_batch_interval_minutes: row?.stockBatchIntervalMinutes ?? 30,
  };
  batchConfigCache.set(branchId, cfg);
  return cfg;
};

export const seedNotificationPreferencesForBranch = (branchId: string): void => {
  const db = getDb();
  const roleRows = db.select().from(roles).where(eq(roles.branchId, branchId)).all();
  for (const role of roleRows) {
    for (const notificationType of NOTIFICATION_TYPES) {
      db.insert(notificationPreferences)
        .values({
          branchId,
          roleId: role.id,
          notificationType,
          isEnabled: 1,
        })
        .onConflictDoNothing()
        .run();
    }
  }
  const existing = db
    .select()
    .from(notificationBatchConfig)
    .where(eq(notificationBatchConfig.branchId, branchId))
    .get();
  if (!existing) {
    db.insert(notificationBatchConfig)
      .values({
        branchId,
        stockBatchingEnabled: 0,
        stockBatchIntervalMinutes: 30,
      })
      .run();
  }
  invalidateNotificationPreferencesCache(branchId);
  invalidateNotificationBatchConfigCache(branchId);
};
