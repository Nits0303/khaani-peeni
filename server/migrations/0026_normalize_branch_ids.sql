-- Sprint 24 follow-up: normalize `branch_id` text values across every branch-scoped
-- table. A regression in earlier user/seed flows wrote branch_id as the float-style
-- string "1.0" (and other "<n>.0" patterns) instead of the integer-style "1". This
-- breaks JS strict equality checks downstream (e.g. loyalty deal item validation),
-- even though SQLite's lax numeric comparison still let pos-data lookups succeed.
--
-- The fix strips a trailing ".0" from any branch_id text whose body before the dot
-- is purely numeric. UUID / non-numeric branch ids are left untouched.
--
-- For `roles` and `role_permissions` the collapse is more delicate: those tables have
-- a unique index on (name, branch_id) / (role_id, permission, branch_id) so two rows
-- like ("Manager","1") and ("Manager","1.0") can coexist today and would conflict
-- after a naive UPDATE. We resolve that by re-pointing dependent rows to the
-- canonical "<n>" row first, then deleting the "<n>.0" duplicates, then normalizing
-- whatever survived.

-- Reassign users tied to a duplicate role_id ("<n>.0") to the canonical "<n>" role
-- before we delete the duplicate. We only collapse rows where the canonical version
-- already exists; otherwise the standard normalization further down handles the row.
UPDATE `users`
SET `role_id` = (
  SELECT canon.`id`
  FROM `roles` canon
  WHERE canon.`name` = (SELECT dup.`name` FROM `roles` dup WHERE dup.`id` = `users`.`role_id`)
    AND canon.`branch_id` = SUBSTR(
      (SELECT dup.`branch_id` FROM `roles` dup WHERE dup.`id` = `users`.`role_id`),
      1,
      LENGTH((SELECT dup.`branch_id` FROM `roles` dup WHERE dup.`id` = `users`.`role_id`)) - 2
    )
)
WHERE EXISTS (
  SELECT 1
  FROM `roles` dup, `roles` canon
  WHERE dup.`id` = `users`.`role_id`
    AND dup.`branch_id` LIKE '%.0'
    AND canon.`name` = dup.`name`
    AND canon.`branch_id` = SUBSTR(dup.`branch_id`, 1, LENGTH(dup.`branch_id`) - 2)
    AND canon.`id` <> dup.`id`
);--> statement-breakpoint

-- Drop role_permissions rows that point at duplicate role_ids; the canonical role's
-- own permissions remain untouched. (We deliberately do not try to merge permissions
-- because the canonical role already had its set seeded.)
DELETE FROM `role_permissions`
WHERE `role_id` IN (
  SELECT dup.`id`
  FROM `roles` dup
  WHERE dup.`branch_id` LIKE '%.0'
    AND EXISTS (
      SELECT 1 FROM `roles` canon
      WHERE canon.`name` = dup.`name`
        AND canon.`branch_id` = SUBSTR(dup.`branch_id`, 1, LENGTH(dup.`branch_id`) - 2)
        AND canon.`id` <> dup.`id`
    )
);--> statement-breakpoint

-- Now safe to delete duplicate role rows; only ones that had a canonical "<n>" sibling.
DELETE FROM `roles`
WHERE `branch_id` LIKE '%.0'
  AND EXISTS (
    SELECT 1 FROM `roles` canon
    WHERE canon.`name` = `roles`.`name`
      AND canon.`branch_id` = SUBSTR(`roles`.`branch_id`, 1, LENGTH(`roles`.`branch_id`) - 2)
      AND canon.`id` <> `roles`.`id`
  );--> statement-breakpoint

UPDATE `users` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `roles` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `role_permissions` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `restaurant_tables` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `customers` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `outlet_config` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `categories` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `items` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `variants` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `modifiers` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `ingredients` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `orders` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `order_items` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `kot_batches` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `kot_batch_items` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `receipts` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `receipt_versions` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `discounts` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `coupons` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `notices` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `audit_logs` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `sync_events` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `receipt_refunds` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `stock_ledger` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `wastage_log` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `floors` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `sections` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `banquets` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `banquet_bookings` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `attendance` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `leave_requests` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `warnings` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `loyalty_config` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `loyalty_deals` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint
UPDATE `loyalty_transactions` SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) WHERE `branch_id` LIKE '%.0' AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);
