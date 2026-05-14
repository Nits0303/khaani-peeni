-- Default floor: one per branch, canonical name "Main Floor" (enforced in API).

ALTER TABLE `floors` ADD COLUMN `is_default` integer DEFAULT 0 NOT NULL;--> statement-breakpoint

UPDATE `floors` SET `is_default` = 1 WHERE `id` IN (
  SELECT MIN(`f`.`id`) FROM `floors` AS `f`
  WHERE `f`.`name` = 'Main Floor' AND `f`.`branch_id` IS NOT NULL AND trim(coalesce(`f`.`branch_id`, '')) <> ''
  GROUP BY `f`.`branch_id`
);--> statement-breakpoint

UPDATE `floors` SET `is_default` = 1 WHERE `is_default` = 0 AND `id` IN (
  SELECT MIN(`f`.`id`) FROM `floors` AS `f`
  WHERE `f`.`branch_id` IS NOT NULL AND trim(coalesce(`f`.`branch_id`, '')) <> ''
    AND NOT EXISTS (
      SELECT 1 FROM `floors` AS `d` WHERE `d`.`branch_id` = `f`.`branch_id` AND `d`.`is_default` = 1
    )
  GROUP BY `f`.`branch_id`
);--> statement-breakpoint

UPDATE `floors` SET `name` = 'Main Floor' WHERE `is_default` = 1;--> statement-breakpoint

CREATE UNIQUE INDEX `idx_floors_one_default_per_branch` ON `floors` (`branch_id`) WHERE `is_default` = 1;
