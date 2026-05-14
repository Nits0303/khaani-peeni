-- Sprint 27 follow-up — per-batch "in process" tracking on the kitchen display.
-- Each KOT card is now controlled independently; new KOTs sent to an order that
-- is already IN_PROCESS no longer inherit the order's status.
ALTER TABLE `kot_batches` ADD COLUMN `kitchen_started_at` text;--> statement-breakpoint

-- Backfill: any existing batch on an order whose status is currently IN_PROCESS
-- was implicitly "in process" under the old logic. Mark it as started so live
-- kitchen workflows don't regress when this migration ships.
UPDATE `kot_batches`
SET `kitchen_started_at` = (datetime('now'))
WHERE `kitchen_started_at` IS NULL
  AND EXISTS (
    SELECT 1 FROM `orders` o
    WHERE o.id = `kot_batches`.`order_id` AND o.status = 'IN_PROCESS'
  );
