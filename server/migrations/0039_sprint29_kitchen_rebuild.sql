-- Sprint 29 — Replace Sprint 28 branch_kitchen_config + per-kitchen mode with kitchen_config,
-- new kitchens shape (no mode / pending_singular_activation), station groups, KOT columns.

PRAGMA foreign_keys=OFF;--> statement-breakpoint

-- 1) Branch routing: kitchen_config replaces branch_kitchen_config
CREATE TABLE `kitchen_config` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL,
  `routing_mode` text DEFAULT 'SINGULAR' NOT NULL,
  `updated_at` text NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
CREATE UNIQUE INDEX `kitchen_config_branch_unique` ON `kitchen_config` (`branch_id`);--> statement-breakpoint

INSERT INTO `kitchen_config` (`branch_id`, `routing_mode`, `updated_at`)
SELECT
  `branch_id`,
  CASE `mode`
    WHEN 'FLOOR_LOCKED' THEN 'FLOOR'
    WHEN 'UNIVERSAL' THEN 'MENU'
    ELSE 'SINGULAR'
  END,
  `updated_at`
FROM `branch_kitchen_config`;--> statement-breakpoint

INSERT INTO `kitchen_config` (`branch_id`, `routing_mode`, `updated_at`)
SELECT `b`.`id`, 'SINGULAR', datetime('now')
FROM `branches` AS `b`
WHERE NOT EXISTS (SELECT 1 FROM `kitchen_config` AS `c` WHERE `c`.`branch_id` = `b`.`id`);--> statement-breakpoint

DROP TABLE `branch_kitchen_config`;--> statement-breakpoint

-- 2) Rebuild kitchens without mode / pending_singular_activation (preserve ids)
CREATE TABLE `kitchens_s29` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL,
  `name` text NOT NULL,
  `floor_id` integer NOT NULL,
  `is_main` integer DEFAULT 0 NOT NULL,
  `is_active` integer DEFAULT 1 NOT NULL,
  `fallback_kitchen_id` integer,
  `deactivated_by_mode_switch` integer DEFAULT 0 NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

INSERT INTO `kitchens_s29` (
  `id`, `branch_id`, `name`, `floor_id`, `is_main`, `is_active`,
  `fallback_kitchen_id`, `deactivated_by_mode_switch`, `created_at`, `updated_at`
)
SELECT
  `id`,
  `branch_id`,
  `name`,
  `floor_id`,
  `is_main`,
  `is_active`,
  `fallback_kitchen_id`,
  `deactivated_by_mode_switch`,
  `created_at`,
  `updated_at`
FROM `kitchens`;--> statement-breakpoint

DROP TABLE `kitchens`;--> statement-breakpoint
ALTER TABLE `kitchens_s29` RENAME TO `kitchens`;--> statement-breakpoint

CREATE INDEX `idx_kitchens_branch` ON `kitchens` (`branch_id`,`is_active`);--> statement-breakpoint
CREATE INDEX `idx_kitchens_floor` ON `kitchens` (`floor_id`);--> statement-breakpoint
CREATE INDEX `idx_kitchens_fallback` ON `kitchens` (`fallback_kitchen_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `kitchens_branch_name_unique` ON `kitchens` (`branch_id`,`name`);--> statement-breakpoint

-- 3) Station groups (empty initially)
CREATE TABLE `station_groups` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL,
  `name` text NOT NULL,
  `routing_strategy` text DEFAULT 'MANUAL' NOT NULL,
  `round_robin_last_kitchen_id` integer,
  `is_active` integer DEFAULT 1 NOT NULL,
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  `updated_at` text NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
CREATE UNIQUE INDEX `station_groups_branch_name_unique` ON `station_groups` (`branch_id`,`name`);--> statement-breakpoint
CREATE INDEX `idx_station_groups_branch` ON `station_groups` (`branch_id`,`is_active`);--> statement-breakpoint

CREATE TABLE `station_group_members` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `group_id` integer NOT NULL,
  `kitchen_id` integer NOT NULL,
  `sort_order` integer DEFAULT 0 NOT NULL,
  FOREIGN KEY (`group_id`) REFERENCES `station_groups`(`id`) ON DELETE CASCADE ON UPDATE no action,
  FOREIGN KEY (`kitchen_id`) REFERENCES `kitchens`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
CREATE UNIQUE INDEX `station_group_members_group_kitchen_unique` ON `station_group_members` (`group_id`,`kitchen_id`);--> statement-breakpoint
CREATE INDEX `idx_sgm_group` ON `station_group_members` (`group_id`);--> statement-breakpoint
CREATE INDEX `idx_sgm_kitchen` ON `station_group_members` (`kitchen_id`);--> statement-breakpoint

-- 4) Items: station group assignment (XOR enforced in API)
ALTER TABLE `items` ADD COLUMN `station_group_id` integer REFERENCES `station_groups`(`id`);--> statement-breakpoint

-- 5) KOT batches / items — Sprint 29 columns
ALTER TABLE `kot_batches` ADD COLUMN `original_kitchen_id` integer REFERENCES `kitchens`(`id`);--> statement-breakpoint

UPDATE `kot_batches`
SET `kitchen_id` = (
  SELECT `k`.`id` FROM `kitchens` AS `k`
  WHERE `k`.`branch_id` = `kot_batches`.`branch_id` AND `k`.`is_main` = 1
  ORDER BY `k`.`id` ASC LIMIT 1
)
WHERE `kitchen_id` IS NULL;--> statement-breakpoint

UPDATE `kot_batches`
SET `kitchen_id` = (
  SELECT `k`.`id` FROM `kitchens` AS `k`
  WHERE `k`.`branch_id` = `kot_batches`.`branch_id`
  ORDER BY `k`.`id` ASC LIMIT 1
)
WHERE `kitchen_id` IS NULL;--> statement-breakpoint

ALTER TABLE `kot_batch_items` ADD COLUMN `current_kitchen_id` integer REFERENCES `kitchens`(`id`);--> statement-breakpoint
ALTER TABLE `kot_batch_items` ADD COLUMN `cooked_at` text;--> statement-breakpoint

CREATE TABLE `kot_item_redistributions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `kot_batch_item_id` integer NOT NULL,
  `from_kitchen_id` integer NOT NULL,
  `to_kitchen_id` integer NOT NULL,
  `redistributed_by` integer NOT NULL,
  `redistributed_at` text NOT NULL,
  `branch_id` text NOT NULL,
  FOREIGN KEY (`kot_batch_item_id`) REFERENCES `kot_batch_items`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`from_kitchen_id`) REFERENCES `kitchens`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`to_kitchen_id`) REFERENCES `kitchens`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`redistributed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
CREATE INDEX `idx_redistributions_batch_item` ON `kot_item_redistributions` (`kot_batch_item_id`);--> statement-breakpoint

-- 6) Permission: KOT redistribution (Admin + Manager)
INSERT INTO `role_permissions` (`role_id`, `branch_id`, `permission`, `granted`)
SELECT `r`.`id`, `r`.`branch_id`, 'CAN_REDISTRIBUTE_KOT', 1
FROM `roles` AS `r`
WHERE `r`.`role_key` IN ('ADMIN', 'MANAGER')
  AND NOT EXISTS (
    SELECT 1 FROM `role_permissions` AS `rp`
    WHERE `rp`.`role_id` = `r`.`id` AND `rp`.`permission` = 'CAN_REDISTRIBUTE_KOT'
  );--> statement-breakpoint

PRAGMA foreign_keys=ON;
