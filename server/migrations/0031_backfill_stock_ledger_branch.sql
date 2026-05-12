-- Sprint 25 (revision): stock-ledger and wastage-log rows created before all
-- inserts started carrying `branch_id` are showing in every branch on the
-- Stock History timeline. The earlier migration 0027 only normalized
-- "<n>.0" → "<n>" — it didn't backfill NULLs. Attribute any orphaned rows to
-- the outlet's primary branch so the new strict branch filter in
-- GET /api/stock/ledger isolates history correctly.

UPDATE `stock_ledger`
SET `branch_id` = (SELECT `branch_id` FROM `outlet_config` LIMIT 1)
WHERE `branch_id` IS NULL
  AND (SELECT `branch_id` FROM `outlet_config` LIMIT 1) IS NOT NULL;--> statement-breakpoint

UPDATE `wastage_log`
SET `branch_id` = (SELECT `branch_id` FROM `outlet_config` LIMIT 1)
WHERE `branch_id` IS NULL
  AND (SELECT `branch_id` FROM `outlet_config` LIMIT 1) IS NOT NULL;
