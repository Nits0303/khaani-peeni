ALTER TABLE `order_items` ADD COLUMN `is_cancelled` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `kot_batches` ADD COLUMN `kot_event_id` text;--> statement-breakpoint
ALTER TABLE `kot_batches` ADD COLUMN `is_cancellation` integer DEFAULT 0 NOT NULL;
