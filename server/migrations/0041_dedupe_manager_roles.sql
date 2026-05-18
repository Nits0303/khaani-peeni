-- Remove duplicate default Manager roles (legacy global row + per-branch row).
-- Keep the branch-scoped MANAGER role; reassign staff and permissions, then delete extras.

UPDATE users
SET role_id = (
  SELECT br.id
  FROM roles br
  WHERE br.role_key = 'MANAGER'
    AND br.branch_id = users.branch_id
  ORDER BY br.id ASC
  LIMIT 1
)
WHERE role_id IN (
  SELECT lg.id
  FROM roles lg
  WHERE lg.role_key = 'MANAGER'
    AND lg.branch_id IS NULL
)
AND users.branch_id IS NOT NULL
AND EXISTS (
  SELECT 1
  FROM roles br
  WHERE br.role_key = 'MANAGER'
    AND br.branch_id = users.branch_id
);--> statement-breakpoint

INSERT INTO role_permissions (role_id, branch_id, permission, granted)
SELECT br.id, br.branch_id, rp.permission, rp.granted
FROM role_permissions rp
INNER JOIN roles lg ON lg.id = rp.role_id
INNER JOIN roles br ON br.role_key = 'MANAGER' AND br.branch_id IS NOT NULL
WHERE lg.role_key = 'MANAGER'
  AND lg.branch_id IS NULL
  AND br.branch_id = COALESCE(lg.branch_id, br.branch_id)
  AND NOT EXISTS (
    SELECT 1
    FROM role_permissions x
    WHERE x.role_id = br.id
      AND x.permission = rp.permission
  );--> statement-breakpoint

UPDATE users
SET role_id = (
  SELECT br.id
  FROM roles br
  WHERE br.role_key = 'MANAGER'
    AND br.branch_id IS NOT NULL
  ORDER BY br.id ASC
  LIMIT 1
)
WHERE role_id IN (
  SELECT lg.id
  FROM roles lg
  WHERE lg.role_key = 'MANAGER'
    AND lg.branch_id IS NULL
);--> statement-breakpoint

DELETE FROM role_permissions
WHERE role_id IN (
  SELECT lg.id
  FROM roles lg
  WHERE lg.role_key = 'MANAGER'
    AND lg.branch_id IS NULL
    AND EXISTS (
      SELECT 1
      FROM roles br
      WHERE br.role_key = 'MANAGER'
        AND br.branch_id IS NOT NULL
    )
);--> statement-breakpoint

UPDATE notification_preferences
SET role_id = (
  SELECT br.id
  FROM roles br
  WHERE br.role_key = 'MANAGER'
    AND br.branch_id = notification_preferences.branch_id
  ORDER BY br.id ASC
  LIMIT 1
)
WHERE role_id IN (
  SELECT lg.id
  FROM roles lg
  WHERE lg.role_key = 'MANAGER'
    AND lg.branch_id IS NULL
)
AND EXISTS (
  SELECT 1
  FROM roles br
  WHERE br.role_key = 'MANAGER'
    AND br.branch_id = notification_preferences.branch_id
);--> statement-breakpoint

DELETE FROM roles
WHERE role_key = 'MANAGER'
  AND branch_id IS NULL
  AND EXISTS (
    SELECT 1
    FROM roles br
    WHERE br.role_key = 'MANAGER'
      AND br.branch_id IS NOT NULL
  );--> statement-breakpoint

UPDATE users
SET role_id = (
  SELECT MIN(r.id)
  FROM roles r
  WHERE r.role_key = 'MANAGER'
    AND r.branch_id = (SELECT r2.branch_id FROM roles r2 WHERE r2.id = users.role_id)
)
WHERE role_id IN (
  SELECT r.id
  FROM roles r
  WHERE r.role_key = 'MANAGER'
    AND r.branch_id IS NOT NULL
    AND r.id <> (
      SELECT MIN(r3.id)
      FROM roles r3
      WHERE r3.role_key = 'MANAGER'
        AND r3.branch_id = r.branch_id
    )
);--> statement-breakpoint

DELETE FROM role_permissions
WHERE role_id IN (
  SELECT r.id
  FROM roles r
  WHERE r.role_key = 'MANAGER'
    AND r.branch_id IS NOT NULL
    AND r.id <> (
      SELECT MIN(r3.id)
      FROM roles r3
      WHERE r3.role_key = 'MANAGER'
        AND r3.branch_id = r.branch_id
    )
);--> statement-breakpoint

DELETE FROM roles
WHERE role_key = 'MANAGER'
  AND branch_id IS NOT NULL
  AND id <> (
    SELECT MIN(r3.id)
    FROM roles r3
    WHERE r3.role_key = 'MANAGER'
      AND r3.branch_id = roles.branch_id
  );--> statement-breakpoint

UPDATE roles
SET branch_id = (SELECT id FROM branches ORDER BY created_at ASC, rowid ASC LIMIT 1),
    role_key = 'MANAGER'
WHERE name = 'Manager'
  AND is_default = 1
  AND branch_id IS NULL
  AND role_key IS NULL;--> statement-breakpoint

UPDATE roles
SET role_key = 'MANAGER'
WHERE name = 'Manager'
  AND is_default = 1
  AND role_key IS NULL;
