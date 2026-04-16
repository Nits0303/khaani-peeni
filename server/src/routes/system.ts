import { Router } from "express";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { syncEvents } from "../db/schema";
import { sendSuccess } from "../lib/api-response";
import { getConnectivitySnapshot } from "../lib/connectivity-state";

export const systemRouter = Router();

/** Sprint 18 — cached connectivity (updated by server watcher every 30s). */
systemRouter.get("/connectivity", (_req, res) => {
  const { mode, last_check_at } = getConnectivitySnapshot();
  const db = getDb();
  const row = db
    .select({ c: sql<number>`count(*)` })
    .from(syncEvents)
    .where(eq(syncEvents.processed, 0))
    .get();
  const unprocessed_sync_events = Number(row?.c ?? 0);
  sendSuccess(res, {
    mode,
    last_check_at,
    unprocessed_sync_events,
  });
});
