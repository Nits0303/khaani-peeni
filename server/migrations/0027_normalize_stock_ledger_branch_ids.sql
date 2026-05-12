-- Earlier migration `0026_normalize_branch_ids.sql` collapsed `"<n>.0"` rows down to
-- `"<n>"` across the branch-scoped tables, but new stock_ledger rows can still slip
-- through as `"<n>.0"` until the inserts started passing a normalized string. This
-- repeats the normalization for stock_ledger so analytics queries match those rows.

UPDATE `stock_ledger`
SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2)
WHERE `branch_id` LIKE '%.0'
  AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);--> statement-breakpoint

UPDATE `wastage_log`
SET `branch_id` = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2)
WHERE `branch_id` LIKE '%.0'
  AND CAST(SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2) AS INTEGER) || '' = SUBSTR(`branch_id`, 1, LENGTH(`branch_id`) - 2);
