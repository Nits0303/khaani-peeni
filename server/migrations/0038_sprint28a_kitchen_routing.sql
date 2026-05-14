-- Sprint 28A — kitchen routing: mandatory floor, main kitchen, fallbacks, item flags.

ALTER TABLE `items` ADD COLUMN `deactivated_with_kitchen` integer DEFAULT 0 NOT NULL;--> statement-breakpoint

ALTER TABLE `kitchens` ADD COLUMN `is_main` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `kitchens` ADD COLUMN `fallback_kitchen_id` integer;--> statement-breakpoint
ALTER TABLE `kitchens` ADD COLUMN `deactivated_by_mode_switch` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `kitchens` ADD COLUMN `pending_singular_activation` integer DEFAULT 0 NOT NULL;--> statement-breakpoint

UPDATE `kitchens` SET `floor_id` = (
  SELECT `f`.`id` FROM `floors` AS `f`
  WHERE `f`.`branch_id` = `kitchens`.`branch_id` AND `f`.`is_default` = 1
  ORDER BY `f`.`id` ASC LIMIT 1
) WHERE `floor_id` IS NULL;--> statement-breakpoint

UPDATE `kitchens` SET `floor_id` = (
  SELECT MIN(`f`.`id`) FROM `floors` AS `f` WHERE `f`.`branch_id` = `kitchens`.`branch_id`
) WHERE `floor_id` IS NULL;--> statement-breakpoint

UPDATE `kitchens` SET `is_main` = 1 WHERE `id` IN (
  SELECT MIN(`k`.`id`) FROM `kitchens` AS `k` WHERE `k`.`name` = 'Main Kitchen' GROUP BY `k`.`branch_id`
);--> statement-breakpoint

UPDATE `kitchens` SET `is_main` = 1 WHERE `is_main` = 0 AND `id` IN (
  SELECT MIN(`k`.`id`) FROM `kitchens` AS `k`
  WHERE NOT EXISTS (
    SELECT 1 FROM `kitchens` AS `k2` WHERE `k2`.`branch_id` = `k`.`branch_id` AND `k2`.`is_main` = 1
  )
  GROUP BY `k`.`branch_id`
);--> statement-breakpoint

PRAGMA foreign_keys=OFF;--> statement-breakpoint

CREATE TABLE `kitchens__28a` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL,
  `name` text NOT NULL,
  `mode` text DEFAULT 'SINGULAR' NOT NULL,
  `floor_id` integer NOT NULL,
  `is_active` integer DEFAULT 1 NOT NULL,
  `is_main` integer DEFAULT 0 NOT NULL,
  `fallback_kitchen_id` integer,
  `deactivated_by_mode_switch` integer DEFAULT 0 NOT NULL,
  `pending_singular_activation` integer DEFAULT 0 NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`floor_id`) REFERENCES `floors`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint

INSERT INTO `kitchens__28a` (
  `id`, `branch_id`, `name`, `mode`, `floor_id`, `is_active`, `is_main`, `fallback_kitchen_id`,
  `deactivated_by_mode_switch`, `pending_singular_activation`, `created_at`, `updated_at`
)
SELECT
  `k`.`id`,
  `k`.`branch_id`,
  `k`.`name`,
  `k`.`mode`,
  COALESCE(
    `k`.`floor_id`,
    (SELECT `f`.`id` FROM `floors` AS `f` WHERE `f`.`branch_id` = `k`.`branch_id` AND `f`.`is_default` = 1 ORDER BY `f`.`id` ASC LIMIT 1),
    (SELECT MIN(`f2`.`id`) FROM `floors` AS `f2` WHERE `f2`.`branch_id` = `k`.`branch_id`)
  ),
  `k`.`is_active`,
  `k`.`is_main`,
  `k`.`fallback_kitchen_id`,
  `k`.`deactivated_by_mode_switch`,
  `k`.`pending_singular_activation`,
  `k`.`created_at`,
  `k`.`updated_at`
FROM `kitchens` AS `k`;--> statement-breakpoint

DROP TABLE `kitchens`;--> statement-breakpoint

ALTER TABLE `kitchens__28a` RENAME TO `kitchens`;--> statement-breakpoint

CREATE INDEX `idx_kitchens_branch` ON `kitchens` (`branch_id`,`is_active`);--> statement-breakpoint
CREATE INDEX `idx_kitchens_floor` ON `kitchens` (`floor_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `kitchens_branch_name_unique` ON `kitchens` (`branch_id`,`name`);--> statement-breakpoint

PRAGMA foreign_keys=ON;
