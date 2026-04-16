-- Sprint 14: Kitchen Staff can log wastage (Stock Ledger tab only).
INSERT OR IGNORE INTO role_permissions (role_id, permission, granted)
SELECT id, 'CAN_LOG_WASTAGE', 1 FROM roles WHERE name = 'Kitchen Staff';
