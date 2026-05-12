ALTER TABLE users ADD COLUMN base_salary integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE users ADD COLUMN shift text;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS attendance (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  user_id integer NOT NULL REFERENCES users(id),
  branch_id text NOT NULL REFERENCES branches(id),
  date text NOT NULL,
  status text NOT NULL,
  marked_by integer NOT NULL REFERENCES users(id),
  notes text,
  created_at text DEFAULT (datetime('now')) NOT NULL,
  updated_at text DEFAULT (datetime('now')) NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS attendance_user_date_unique ON attendance(user_id, date);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS leave_requests (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  user_id integer NOT NULL REFERENCES users(id),
  branch_id text NOT NULL REFERENCES branches(id),
  date text NOT NULL,
  leave_type text NOT NULL,
  status text DEFAULT 'PENDING' NOT NULL,
  reason text,
  reviewed_by integer REFERENCES users(id),
  reviewed_at text,
  created_at text DEFAULT (datetime('now')) NOT NULL,
  updated_at text DEFAULT (datetime('now')) NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS leave_requests_user_date_unique ON leave_requests(user_id, date);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS warnings (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  user_id integer NOT NULL REFERENCES users(id),
  branch_id text NOT NULL REFERENCES branches(id),
  message text NOT NULL,
  severity text NOT NULL,
  created_by integer NOT NULL REFERENCES users(id),
  created_at text DEFAULT (datetime('now')) NOT NULL
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_attendance_user_date ON attendance(user_id, date);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_attendance_branch_date ON attendance(branch_id, date);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_leave_user_date ON leave_requests(user_id, date);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_leave_branch_status ON leave_requests(branch_id, status);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_warnings_user ON warnings(user_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_warnings_branch ON warnings(branch_id);--> statement-breakpoint

DROP INDEX IF EXISTS roles_name_unique;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS roles_name_branch_unique ON roles(name, branch_id);--> statement-breakpoint

INSERT INTO roles (name, branch_id, role_key, is_default, created_at)
SELECT 'Manager', b.id, 'MANAGER', 1, datetime('now')
FROM branches b
WHERE NOT EXISTS (
  SELECT 1
  FROM roles r
  WHERE r.branch_id = b.id
    AND r.role_key = 'MANAGER'
);--> statement-breakpoint

INSERT INTO role_permissions (role_id, branch_id, permission, granted)
SELECT r.id, r.branch_id, p.permission, 1
FROM roles r
JOIN (
  SELECT 'ACCESS_DASHBOARD' AS permission
  UNION ALL SELECT 'ACCESS_ORDERS'
  UNION ALL SELECT 'ACCESS_RECEIPTS'
  UNION ALL SELECT 'CAN_CREATE_ORDER'
  UNION ALL SELECT 'CAN_EDIT_ORDER'
  UNION ALL SELECT 'CAN_CANCEL_ORDER'
  UNION ALL SELECT 'CAN_MARK_ORDER_COMPLETED'
  UNION ALL SELECT 'CAN_SEND_KOT'
  UNION ALL SELECT 'CAN_PRINT_INVOICE'
  UNION ALL SELECT 'CAN_MANAGE_STAFF_ATTENDANCE'
  UNION ALL SELECT 'CAN_MANAGE_LEAVE_REQUESTS'
  UNION ALL SELECT 'CAN_CREATE_WARNING'
) p
WHERE r.role_key = 'MANAGER'
  AND NOT EXISTS (
    SELECT 1
    FROM role_permissions rp
    WHERE rp.role_id = r.id
      AND rp.permission = p.permission
  );
