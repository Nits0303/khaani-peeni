CREATE TABLE IF NOT EXISTS `branches` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`code` text NOT NULL UNIQUE,
	`address` text,
	`phone` text,
	`email` text,
	`target_sales` integer DEFAULT 0 NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);--> statement-breakpoint

ALTER TABLE `users` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `is_super_admin` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `branches` ADD COLUMN `address` text;--> statement-breakpoint
ALTER TABLE `branches` ADD COLUMN `phone` text;--> statement-breakpoint
ALTER TABLE `branches` ADD COLUMN `email` text;--> statement-breakpoint
ALTER TABLE `branches` ADD COLUMN `target_sales` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `branches` ADD COLUMN `is_active` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `branches` ADD COLUMN `created_at` text DEFAULT (datetime('now')) NOT NULL;--> statement-breakpoint
ALTER TABLE `branches` ADD COLUMN `updated_at` text DEFAULT (datetime('now')) NOT NULL;--> statement-breakpoint
ALTER TABLE `roles` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `roles` ADD COLUMN `role_key` text;--> statement-breakpoint
ALTER TABLE `role_permissions` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `order_items` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `kot_batches` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `kot_batch_items` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `receipt_versions` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `categories` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `items` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `variants` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `modifiers` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `ingredients` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `wastage_log` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `customers` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `floors` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `sections` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `restaurant_tables` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `banquets` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `banquet_bookings` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `notices` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `sync_events` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `discounts` ADD COLUMN `branch_id` text;--> statement-breakpoint
ALTER TABLE `coupons` ADD COLUMN `branch_id` text;--> statement-breakpoint

INSERT INTO `branches` (`id`, `name`, `code`, `target_sales`, `is_active`, `created_at`, `updated_at`)
SELECT
  '00000000-0000-0000-0000-000000000001',
  'Main Branch',
  'MAIN',
  0,
  1,
  datetime('now'),
  datetime('now')
WHERE NOT EXISTS (SELECT 1 FROM `branches`);--> statement-breakpoint

UPDATE `orders` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `order_items` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `kot_batches` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `kot_batch_items` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `receipts` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `receipt_versions` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `categories` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `items` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `variants` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `modifiers` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `ingredients` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `stock_ledger` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `wastage_log` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `roles` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `role_permissions` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `customers` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `floors` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `sections` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `restaurant_tables` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `banquets` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `banquet_bookings` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `notices` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `sync_events` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `discounts` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `coupons` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `audit_logs` SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1) WHERE `branch_id` IS NULL;--> statement-breakpoint
UPDATE `users`
SET `branch_id` = (SELECT `id` FROM `branches` ORDER BY `created_at` ASC, rowid ASC LIMIT 1)
WHERE `is_super_admin` = 0 AND `branch_id` IS NULL;
