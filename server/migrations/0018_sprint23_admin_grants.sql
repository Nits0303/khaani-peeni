-- Sprint 23 follow-up: existing Admin (and Manager) roles need the three new staff-management
-- permissions. The Sprint 23 migration only seeded the new permissions for the freshly inserted
-- Manager role, leaving the previously existing Admin role without them. This migration back-fills
-- those grants for both roles in every branch, idempotently.

-- 1) Back-fill role_key for existing roles that were created before role_key existed (Sprint 22
--    added the column but did not populate it). We map by the role name. Cashier/Waiter/Kitchen
--    Staff are also normalised here so future migrations can rely on role_key.
UPDATE `roles`
SET `role_key` = CASE
  WHEN `name` = 'Admin' THEN 'ADMIN'
  WHEN `name` = 'Manager' THEN 'MANAGER'
  WHEN `name` = 'Cashier' THEN 'CASHIER'
  WHEN `name` = 'Waiter' THEN 'WAITER'
  WHEN `name` = 'Kitchen Staff' THEN 'KITCHEN_STAFF'
  ELSE `role_key`
END
WHERE `role_key` IS NULL
  AND `name` IN ('Admin', 'Manager', 'Cashier', 'Waiter', 'Kitchen Staff');--> statement-breakpoint

-- 2) Grant the three new permissions to every Admin role in every branch. Match by role_key OR
--    by name (defensive: covers the case where a previous attempt did not back-fill role_key).
INSERT INTO `role_permissions` (`role_id`, `branch_id`, `permission`, `granted`)
SELECT r.id, r.branch_id, p.permission, 1
FROM `roles` r
JOIN (
  SELECT 'CAN_MANAGE_STAFF_ATTENDANCE' AS permission
  UNION ALL SELECT 'CAN_MANAGE_LEAVE_REQUESTS'
  UNION ALL SELECT 'CAN_CREATE_WARNING'
) p
WHERE (r.role_key = 'ADMIN' OR r.name = 'Admin')
  AND NOT EXISTS (
    SELECT 1
    FROM `role_permissions` rp
    WHERE rp.role_id = r.id
      AND rp.permission = p.permission
  );--> statement-breakpoint

-- 3) Defensive: same grant for Manager (no-op if Sprint 23's migration already did it).
INSERT INTO `role_permissions` (`role_id`, `branch_id`, `permission`, `granted`)
SELECT r.id, r.branch_id, p.permission, 1
FROM `roles` r
JOIN (
  SELECT 'CAN_MANAGE_STAFF_ATTENDANCE' AS permission
  UNION ALL SELECT 'CAN_MANAGE_LEAVE_REQUESTS'
  UNION ALL SELECT 'CAN_CREATE_WARNING'
) p
WHERE (r.role_key = 'MANAGER' OR r.name = 'Manager')
  AND NOT EXISTS (
    SELECT 1
    FROM `role_permissions` rp
    WHERE rp.role_id = r.id
      AND rp.permission = p.permission
  );
