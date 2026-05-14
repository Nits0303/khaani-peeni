-- Sprint 28 — Multi-Kitchen KOT Routing System.
-- Adds the kitchens registry, the branch-level routing mode config, and the
-- kitchen_id link columns on items / users / kot_batches. Seeds one "Main
-- Kitchen" + SINGULAR mode for every existing branch and backfills the
-- historical kot_batches + kitchen-staff users so nothing changes for live
-- single-kitchen branches when this migration ships.

CREATE TABLE `kitchens` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL,
  `name` text NOT NULL,
  `mode` text DEFAULT 'SINGULAR' NOT NULL,
  `floor_id` integer,
  `is_active` integer DEFAULT 1 NOT NULL,
  `created_at` text DEFAULT (datetime('now')) NOT NULL,
  `updated_at` text DEFAULT (datetime('now')) NOT NULL,
  FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

CREATE INDEX `idx_kitchens_branch` ON `kitchens` (`branch_id`,`is_active`);--> statement-breakpoint
CREATE INDEX `idx_kitchens_floor` ON `kitchens` (`floor_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `kitchens_branch_name_unique` ON `kitchens` (`branch_id`,`name`);--> statement-breakpoint

CREATE TABLE `branch_kitchen_config` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL,
  `mode` text DEFAULT 'SINGULAR' NOT NULL,
  `updated_at` text DEFAULT (datetime('now')) NOT NULL,
  FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

CREATE UNIQUE INDEX `branch_kitchen_config_branch_unique` ON `branch_kitchen_config` (`branch_id`);--> statement-breakpoint

ALTER TABLE `items` ADD COLUMN `kitchen_id` integer;--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `kitchen_id` integer;--> statement-breakpoint
ALTER TABLE `kot_batches` ADD COLUMN `kitchen_id` integer;--> statement-breakpoint

-- Seed SINGULAR config + Main Kitchen for every existing branch.
INSERT INTO `branch_kitchen_config` (`branch_id`, `mode`, `updated_at`)
SELECT b.id, 'SINGULAR', datetime('now')
FROM `branches` b
WHERE NOT EXISTS (SELECT 1 FROM `branch_kitchen_config` c WHERE c.branch_id = b.id);--> statement-breakpoint

INSERT INTO `kitchens` (`branch_id`, `name`, `mode`, `floor_id`, `is_active`, `created_at`, `updated_at`)
SELECT b.id, 'Main Kitchen', 'SINGULAR', NULL, 1, datetime('now'), datetime('now')
FROM `branches` b
WHERE NOT EXISTS (SELECT 1 FROM `kitchens` k WHERE k.branch_id = b.id);--> statement-breakpoint

-- Backfill historical KOT batches to the branch's Main Kitchen.
UPDATE `kot_batches`
SET `kitchen_id` = (
  SELECT k.id FROM `kitchens` k
  WHERE k.branch_id = `kot_batches`.`branch_id`
  ORDER BY k.id ASC LIMIT 1
)
WHERE `kitchen_id` IS NULL;--> statement-breakpoint

-- Backfill kitchen-staff users to their branch's Main Kitchen so existing live
-- KITCHEN tabs do not flip to the empty state mid-shift.
UPDATE `users`
SET `kitchen_id` = (
  SELECT k.id FROM `kitchens` k
  WHERE k.branch_id = `users`.`branch_id`
  ORDER BY k.id ASC LIMIT 1
)
WHERE `kitchen_id` IS NULL
  AND `branch_id` IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM `roles` r
    WHERE r.id = `users`.`role_id` AND r.role_key = 'KITCHEN_STAFF'
  );--> statement-breakpoint

-- Grant CAN_MANAGE_KITCHENS to existing Admin and Manager roles in every branch.
INSERT INTO `role_permissions` (`role_id`, `branch_id`, `permission`, `granted`)
SELECT r.id, r.branch_id, 'CAN_MANAGE_KITCHENS', 1
FROM `roles` r
WHERE r.role_key IN ('ADMIN', 'MANAGER')
  AND NOT EXISTS (
    SELECT 1 FROM `role_permissions` rp
    WHERE rp.role_id = r.id AND rp.permission = 'CAN_MANAGE_KITCHENS'
  );
