CREATE TABLE IF NOT EXISTS `notification_preferences` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL,
  `role_id` integer NOT NULL,
  `notification_type` text NOT NULL,
  `is_enabled` integer DEFAULT 1 NOT NULL,
  FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `notification_preferences_branch_role_type_unique` ON `notification_preferences` (`branch_id`, `role_id`, `notification_type`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `notification_batch_config` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL,
  `stock_batching_enabled` integer DEFAULT 0 NOT NULL,
  `stock_batch_interval_minutes` integer DEFAULT 30 NOT NULL,
  `updated_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `notification_batch_config_branch_unique` ON `notification_batch_config` (`branch_id`);
