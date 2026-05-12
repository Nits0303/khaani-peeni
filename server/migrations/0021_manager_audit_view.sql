-- Sprint 23B follow-up: grant the new CAN_VIEW_AUDIT_LOGS permission so the Manager role can
-- open the "Audit and Activity Logs" sub-section in Restaurant Settings (read-only). Admin
-- gets it too for consistency, even though they can already access audit logs via the
-- catch-all CAN_CONFIGURE_SETTINGS permission. Idempotent via NOT EXISTS.

INSERT INTO `role_permissions` (`role_id`, `branch_id`, `permission`, `granted`)
SELECT r.id, r.branch_id, 'CAN_VIEW_AUDIT_LOGS', 1
FROM `roles` r
WHERE (r.role_key IN ('ADMIN', 'MANAGER') OR r.name IN ('Admin', 'Manager'))
  AND NOT EXISTS (
    SELECT 1
    FROM `role_permissions` rp
    WHERE rp.role_id = r.id
      AND rp.permission = 'CAN_VIEW_AUDIT_LOGS'
  );
