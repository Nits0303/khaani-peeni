-- Sprint 23B: Waiter role should not have ACCESS_DASHBOARD. Strip the permission so existing
-- waiters fall back to /orders on login and don't see the Dashboard nav link.
DELETE FROM `role_permissions`
WHERE `permission` = 'ACCESS_DASHBOARD'
  AND `role_id` IN (
    SELECT `id` FROM `roles` WHERE `role_key` = 'WAITER' OR `name` = 'Waiter'
  );
