-- Sprint 25 — Suppliers, Purchase Orders, Reservations, plus customer Birthday/Anniversary
-- and the new CAN_MANAGE_RESERVATIONS permission grant for default roles.
--
-- This migration is purely additive. Nothing from previous sprints is modified or
-- removed. All new tables are branch-scoped using the BMS pattern from Sprint 22.

-- ---------------------------------------------------------------------------
-- 1) Suppliers
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `suppliers` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `name` text NOT NULL,
  `contact_name` text,
  `phone` text,
  `email` text,
  `address` text,
  `gst_number` text,
  `payment_terms` text,
  `is_active` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_suppliers_branch` ON `suppliers`(`branch_id`, `is_active`);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2) Purchase Orders + line items
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `purchase_orders` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `po_number` text NOT NULL,
  `supplier_id` integer NOT NULL REFERENCES `suppliers`(`id`),
  `status` text NOT NULL DEFAULT 'DRAFT',
  `expected_delivery` text,
  `notes` text,
  `total_amount` integer NOT NULL DEFAULT 0,
  `created_by` integer NOT NULL REFERENCES `users`(`id`),
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uq_po_branch_number` ON `purchase_orders`(`branch_id`, `po_number`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_po_branch_status` ON `purchase_orders`(`branch_id`, `status`, `created_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_po_supplier` ON `purchase_orders`(`supplier_id`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `purchase_order_items` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `po_id` integer NOT NULL REFERENCES `purchase_orders`(`id`) ON DELETE CASCADE,
  `ingredient_id` integer NOT NULL REFERENCES `ingredients`(`id`),
  `quantity_ordered` real NOT NULL,
  `quantity_received` real NOT NULL DEFAULT 0,
  `unit_cost` integer NOT NULL DEFAULT 0,
  `line_total` integer NOT NULL DEFAULT 0,
  `notes` text,
  CHECK (`quantity_ordered` > 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uq_po_item` ON `purchase_order_items`(`po_id`, `ingredient_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_po_items_po` ON `purchase_order_items`(`po_id`);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3) Reservations
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `reservations` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `guest_name` text NOT NULL,
  `phone` text NOT NULL,
  `email` text,
  `customer_id` integer REFERENCES `customers`(`id`),
  `reservation_date` text NOT NULL,
  `start_time` text NOT NULL,
  `duration_minutes` integer NOT NULL DEFAULT 60,
  `party_size` integer NOT NULL DEFAULT 2,
  `table_id` integer REFERENCES `restaurant_tables`(`id`),
  `floor_id` integer REFERENCES `floors`(`id`),
  `status` text NOT NULL DEFAULT 'PENDING',
  `special_requests` text,
  `order_id` integer REFERENCES `orders`(`id`),
  `is_late_flagged` integer NOT NULL DEFAULT 0,
  `created_by` integer NOT NULL REFERENCES `users`(`id`),
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reservations_branch_date` ON `reservations`(`branch_id`, `reservation_date`, `status`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reservations_table` ON `reservations`(`table_id`, `reservation_date`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reservations_customer` ON `reservations`(`customer_id`);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4) Customers — birthday + anniversary
-- ---------------------------------------------------------------------------
ALTER TABLE `customers` ADD COLUMN `birthday` text;--> statement-breakpoint
ALTER TABLE `customers` ADD COLUMN `anniversary` text;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5) Permissions — grant CAN_MANAGE_RESERVATIONS to Admin / Manager / Cashier / Waiter
--    across all branches. Idempotent: skip if already granted. Kitchen Staff is
--    intentionally excluded.
-- ---------------------------------------------------------------------------
INSERT INTO `role_permissions` (`role_id`, `branch_id`, `permission`, `granted`)
SELECT r.id, r.branch_id, 'CAN_MANAGE_RESERVATIONS', 1
FROM `roles` r
WHERE (
        r.role_key IN ('ADMIN', 'MANAGER', 'CASHIER', 'WAITER')
        OR r.name IN ('Admin', 'Manager', 'Cashier', 'Waiter')
      )
  AND NOT EXISTS (
    SELECT 1
    FROM `role_permissions` rp
    WHERE rp.role_id = r.id
      AND rp.permission = 'CAN_MANAGE_RESERVATIONS'
  );
