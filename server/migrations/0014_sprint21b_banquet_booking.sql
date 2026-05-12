ALTER TABLE `banquets` ADD COLUMN `capacity` integer DEFAULT 50 NOT NULL;--> statement-breakpoint
ALTER TABLE `banquet_bookings` ADD COLUMN `staff_count` integer DEFAULT 1 NOT NULL;
