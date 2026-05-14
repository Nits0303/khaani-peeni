-- Sprint 26 — grant CAN_MERGE_TABLES to Admin / Manager / Waiter on every existing branch.
-- Idempotent: skips rows that already exist via NOT EXISTS on (role_id, permission).
INSERT INTO `role_permissions` (`role_id`, `branch_id`, `permission`, `granted`)
SELECT r.id, r.branch_id, 'CAN_MERGE_TABLES', 1
FROM `roles` r
WHERE (r.role_key IN ('ADMIN', 'MANAGER', 'WAITER') OR r.name IN ('Admin', 'Manager', 'Waiter'))
  AND NOT EXISTS (
    SELECT 1 FROM `role_permissions` rp
    WHERE rp.role_id = r.id AND rp.permission = 'CAN_MERGE_TABLES'
  );
