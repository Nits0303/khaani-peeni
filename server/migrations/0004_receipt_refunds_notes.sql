CREATE TABLE `receipt_refunds` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `receipt_id` integer NOT NULL,
  `amount_paise` integer NOT NULL,
  `reason` text NOT NULL,
  `created_by` integer NOT NULL,
  `created_at` text DEFAULT (datetime('now')) NOT NULL,
  `branch_id` text NOT NULL,
  FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_receipt_refunds_receipt` ON `receipt_refunds` (`receipt_id`);
--> statement-breakpoint
CREATE TABLE `receipt_notes` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `receipt_id` integer NOT NULL,
  `body` text NOT NULL,
  `is_internal` integer DEFAULT 1 NOT NULL,
  `created_by` integer NOT NULL,
  `created_at` text DEFAULT (datetime('now')) NOT NULL,
  FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_receipt_notes_receipt` ON `receipt_notes` (`receipt_id`);
--> statement-breakpoint
INSERT OR IGNORE INTO `role_permissions` (`role_id`, `permission`, `granted`)
SELECT `id`, 'CAN_REFUND_RECEIPT', 1 FROM `roles` WHERE `name` = 'Admin';
