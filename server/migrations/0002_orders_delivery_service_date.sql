ALTER TABLE `orders` ADD COLUMN `delivery_address` text;--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `service_date` text NOT NULL DEFAULT '2000-01-01';--> statement-breakpoint
UPDATE `orders` SET `service_date` = substr(`created_at`, 1, 10) WHERE length(`created_at`) >= 10;
