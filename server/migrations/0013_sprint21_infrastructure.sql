-- Sprint 21: Infrastructure module — floors, sections, banquets, merges.
-- Table canvas columns on restaurant_tables / orders are applied idempotently in server/src/db/index.ts
-- (ensureSprint21InfrastructureSqlite) so interrupted runs cannot fail with "duplicate column".

CREATE TABLE IF NOT EXISTS `floors` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `sections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`floor_id` integer NOT NULL,
	`name` text NOT NULL,
	`canvas_x` real NOT NULL,
	`canvas_y` real NOT NULL,
	`canvas_width` real NOT NULL,
	`canvas_height` real NOT NULL,
	`color` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS `idx_sections_floor` ON `sections` (`floor_id`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `banquets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`floor_id` integer NOT NULL,
	`section_id` integer NOT NULL,
	`name` text NOT NULL,
	`canvas_x` real NOT NULL,
	`canvas_y` real NOT NULL,
	`canvas_width` real DEFAULT 280 NOT NULL,
	`canvas_height` real DEFAULT 200 NOT NULL,
	`status` text DEFAULT 'available' NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`section_id`) REFERENCES `sections`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS `idx_banquets_floor` ON `banquets` (`floor_id`, `section_id`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `banquet_bookings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`banquet_id` integer NOT NULL,
	`customer_name` text NOT NULL,
	`customer_phone` text,
	`customer_email` text,
	`event_type` text NOT NULL,
	`guest_count` integer NOT NULL,
	`start_time` text NOT NULL,
	`end_time` text NOT NULL,
	`payment_method_id` integer,
	`advance_amount` integer DEFAULT 0 NOT NULL,
	`advance_paid` integer DEFAULT 0 NOT NULL,
	`notes` text,
	`status` text DEFAULT 'upcoming' NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`banquet_id`) REFERENCES `banquets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payment_method_id`) REFERENCES `payment_modes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS `idx_bookings_banquet` ON `banquet_bookings` (`banquet_id`, `status`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `banquet_booking_staff` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`booking_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	FOREIGN KEY (`booking_id`) REFERENCES `banquet_bookings`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS `banquet_booking_staff_booking_user` ON `banquet_booking_staff` (`booking_id`, `user_id`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `banquet_receipts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`booking_id` integer NOT NULL,
	`receipt_number` text NOT NULL,
	`amount` integer NOT NULL,
	`payment_method_id` integer,
	`payment_status` text DEFAULT 'paid' NOT NULL,
	`notes` text,
	`issued_by` integer NOT NULL,
	`issued_at` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`booking_id`) REFERENCES `banquet_bookings`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payment_method_id`) REFERENCES `payment_modes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`issued_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS `banquet_receipts_number` ON `banquet_receipts` (`receipt_number`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `merged_tables` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`anchor_table_id` integer NOT NULL,
	`order_id` integer NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`anchor_table_id`) REFERENCES `restaurant_tables`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS `idx_merged_tables_order` ON `merged_tables` (`order_id`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `merged_table_members` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`merge_id` integer NOT NULL,
	`table_id` integer NOT NULL,
	FOREIGN KEY (`merge_id`) REFERENCES `merged_tables`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`table_id`) REFERENCES `restaurant_tables`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS `merged_table_members_merge_table` ON `merged_table_members` (`merge_id`, `table_id`);--> statement-breakpoint

INSERT INTO `floors` (`name`, `sort_order`, `is_active`, `created_at`, `updated_at`)
SELECT 'Main Floor', 0, 1, datetime('now'), datetime('now')
WHERE NOT EXISTS (SELECT 1 FROM `floors` LIMIT 1);--> statement-breakpoint

INSERT INTO `sections` (`floor_id`, `name`, `canvas_x`, `canvas_y`, `canvas_width`, `canvas_height`, `sort_order`, `is_active`, `created_at`, `updated_at`)
SELECT `f`.`id`, 'General', 50, 50, 900, 600, 0, 1, datetime('now'), datetime('now')
FROM `floors` AS `f`
WHERE `f`.`name` = 'Main Floor'
  AND NOT EXISTS (SELECT 1 FROM `sections` AS `s` WHERE `s`.`floor_id` = `f`.`id` LIMIT 1);
