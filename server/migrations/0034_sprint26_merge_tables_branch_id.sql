-- Sprint 26 — add branch scoping to merged_tables.
ALTER TABLE `merged_tables` ADD COLUMN `branch_id` text;--> statement-breakpoint

-- Backfill branch_id from the linked order so existing rows are branch-scoped.
UPDATE `merged_tables`
SET `branch_id` = (
  SELECT o.branch_id FROM `orders` o WHERE o.id = `merged_tables`.`order_id`
)
WHERE `branch_id` IS NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS `idx_merged_tables_branch` ON `merged_tables` (`branch_id`, `is_active`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_merged_members_table` ON `merged_table_members` (`table_id`);
