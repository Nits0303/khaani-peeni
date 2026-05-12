-- Sprint 23B: open up specific Restaurant Settings sub-sections to the Manager role.
-- v1 had "Restaurant Settings = Admin only". Manager now needs ACCESS_SETTINGS plus the
-- fine-grained permissions for the four allowed sub-sections (Tables, Mark Attendance,
-- Staff/Roles, Notices). Two new permissions are introduced (CAN_MANAGE_TABLES,
-- CAN_MANAGE_NOTICES) so we don't have to grant the catch-all CAN_CONFIGURE_SETTINGS
-- (which would also unlock System / Business / Billing / Audit).

-- 1) Grant the two new permissions to every Admin role across all branches.
INSERT INTO `role_permissions` (`role_id`, `branch_id`, `permission`, `granted`)
SELECT r.id, r.branch_id, p.permission, 1
FROM `roles` r
JOIN (
  SELECT 'CAN_MANAGE_TABLES' AS permission
  UNION ALL SELECT 'CAN_MANAGE_NOTICES'
) p
WHERE (r.role_key = 'ADMIN' OR r.name = 'Admin')
  AND NOT EXISTS (
    SELECT 1
    FROM `role_permissions` rp
    WHERE rp.role_id = r.id
      AND rp.permission = p.permission
  );--> statement-breakpoint

-- 2) Grant Manager the additional permissions needed to access the four allowed sub-sections.
INSERT INTO `role_permissions` (`role_id`, `branch_id`, `permission`, `granted`)
SELECT r.id, r.branch_id, p.permission, 1
FROM `roles` r
JOIN (
  SELECT 'ACCESS_SETTINGS' AS permission
  UNION ALL SELECT 'CAN_MANAGE_STAFF'
  UNION ALL SELECT 'CAN_MANAGE_ROLES'
  UNION ALL SELECT 'CAN_MANAGE_TABLES'
  UNION ALL SELECT 'CAN_MANAGE_NOTICES'
) p
WHERE (r.role_key = 'MANAGER' OR r.name = 'Manager')
  AND NOT EXISTS (
    SELECT 1
    FROM `role_permissions` rp
    WHERE rp.role_id = r.id
      AND rp.permission = p.permission
  );
