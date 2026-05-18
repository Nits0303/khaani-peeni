import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { kotBatchItems, kotBatches, orderItems, orders, kitchens, stationGroupMembers, stationGroups } from "../db/schema";

type Db = AppDatabase;

export type StationGroupRoutingStrategy = "ROUND_ROBIN" | "LEAST_LOADED" | "MANUAL";

/** MANUAL strategy uses Round Robin for the initial KOT send (per sprint spec). */
export const effectiveStationStrategy = (strategy: string): "ROUND_ROBIN" | "LEAST_LOADED" => {
  const s = strategy.trim().toUpperCase();
  if (s === "LEAST_LOADED") {
    return "LEAST_LOADED";
  }
  return "ROUND_ROBIN";
};

export const pickRoundRobinKitchen = (
  memberKitchenIds: number[],
  lastKitchenId: number | null
): number | null => {
  if (memberKitchenIds.length === 0) {
    return null;
  }
  if (lastKitchenId == null) {
    return memberKitchenIds[0] ?? null;
  }
  const idx = memberKitchenIds.indexOf(lastKitchenId);
  if (idx < 0) {
    return memberKitchenIds[0] ?? null;
  }
  return memberKitchenIds[(idx + 1) % memberKitchenIds.length] ?? null;
};

export const pickLeastLoadedKitchen = (db: Db, branchId: string, memberKitchenIds: number[]): number | null => {
  if (memberKitchenIds.length === 0) {
    return null;
  }
  let bestId = memberKitchenIds[0]!;
  let bestCount = Number.POSITIVE_INFINITY;
  for (const kid of memberKitchenIds) {
    const row = db
      .select({ c: sql<number>`count(*)` })
      .from(kotBatchItems)
      .innerJoin(kotBatches, eq(kotBatchItems.kotBatchId, kotBatches.id))
      .innerJoin(orderItems, eq(kotBatchItems.orderItemId, orderItems.id))
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.branchId, branchId),
          inArray(orders.status, ["PENDING", "IN_PROCESS"]),
          eq(kotBatches.kitchenId, kid),
          isNull(kotBatchItems.cookedAt),
          eq(orderItems.isCancelled, 0),
          or(eq(kotBatches.deliveryStatus, "SENT"), eq(kotBatches.deliveryStatus, "DELIVERED"))
        )
      )
      .get();
    const c = Number(row?.c ?? 0);
    if (c < bestCount) {
      bestCount = c;
      bestId = kid;
    }
  }
  return bestId;
};

export type StationGroupDeferLeastLoaded = {
  groupId: number;
  memberIds: number[];
  groupName: string;
};

export type StationGroupRouteResult =
  | { ok: true; kitchenId: number; roundRobinUpdate?: { groupId: number; kitchenId: number } }
  | { ok: true; deferLeastLoaded: StationGroupDeferLeastLoaded }
  | { ok: false; message: string };

/**
 * Resolve target kitchen for an item assigned to a station group.
 * Round-robin pointer updates are returned for the caller to apply inside the KOT transaction.
 */
export const resolveStationGroupKitchen = (
  db: Db,
  branchId: string,
  groupId: number,
  groupName: string,
  opts?: { deferLeastLoaded?: boolean }
): StationGroupRouteResult => {
  const group = db
    .select()
    .from(stationGroups)
    .where(and(eq(stationGroups.id, groupId), eq(stationGroups.branchId, branchId), eq(stationGroups.isActive, 1)))
    .get();
  if (!group) {
    return { ok: false, message: `Station Group '${groupName}' is not available.` };
  }

  const members = db
    .select({ kitchenId: stationGroupMembers.kitchenId })
    .from(stationGroupMembers)
    .innerJoin(kitchens, eq(stationGroupMembers.kitchenId, kitchens.id))
    .where(
      and(
        eq(stationGroupMembers.groupId, groupId),
        eq(kitchens.branchId, branchId),
        eq(kitchens.isActive, 1)
      )
    )
    .orderBy(asc(stationGroupMembers.sortOrder), asc(stationGroupMembers.id))
    .all();
  const memberIds = members.map((m) => m.kitchenId);
  if (memberIds.length === 0) {
    return { ok: false, message: `Station Group '${groupName}' has no active kitchens.` };
  }

  const strategy = effectiveStationStrategy(group.routingStrategy);
  if (strategy === "LEAST_LOADED" && opts?.deferLeastLoaded) {
    return { ok: true, deferLeastLoaded: { groupId, memberIds, groupName } };
  }
  let target: number | null = null;
  if (strategy === "LEAST_LOADED") {
    target = pickLeastLoadedKitchen(db, branchId, memberIds);
  } else {
    target = pickRoundRobinKitchen(memberIds, group.roundRobinLastKitchenId ?? null);
  }
  if (target == null) {
    return { ok: false, message: `Station Group '${groupName}' has no active kitchens.` };
  }

  if (strategy === "ROUND_ROBIN") {
    return {
      ok: true,
      kitchenId: target,
      roundRobinUpdate: { groupId, kitchenId: target },
    };
  }
  return { ok: true, kitchenId: target };
};
