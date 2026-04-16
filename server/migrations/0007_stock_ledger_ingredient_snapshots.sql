-- Snapshots preserve ingredient name/unit on ledger & wastage after ingredient deletion (FK SET NULL).
PRAGMA foreign_keys = OFF;
--> statement-breakpoint
CREATE TABLE `stock_ledger__new` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ingredient_id` integer,
	`entry_type` text NOT NULL,
	`quantity_change` real NOT NULL,
	`stock_before` real NOT NULL,
	`stock_after` real NOT NULL,
	`reference_type` text,
	`reference_id` integer,
	`performed_by` integer NOT NULL,
	`notes` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`ingredient_name_snapshot` text,
	`ingredient_unit_snapshot` text,
	FOREIGN KEY (`ingredient_id`) REFERENCES `ingredients`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`performed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `stock_ledger__new` (
	`id`, `ingredient_id`, `entry_type`, `quantity_change`, `stock_before`, `stock_after`,
	`reference_type`, `reference_id`, `performed_by`, `notes`, `created_at`,
	`ingredient_name_snapshot`, `ingredient_unit_snapshot`
)
SELECT
	sl.`id`,
	sl.`ingredient_id`,
	sl.`entry_type`,
	sl.`quantity_change`,
	sl.`stock_before`,
	sl.`stock_after`,
	sl.`reference_type`,
	sl.`reference_id`,
	sl.`performed_by`,
	sl.`notes`,
	sl.`created_at`,
	i.`name`,
	i.`unit`
FROM `stock_ledger` AS sl
LEFT JOIN `ingredients` AS i ON i.`id` = sl.`ingredient_id`;
--> statement-breakpoint
DROP TABLE `stock_ledger`;
--> statement-breakpoint
ALTER TABLE `stock_ledger__new` RENAME TO `stock_ledger`;
--> statement-breakpoint
CREATE INDEX `idx_stock_ledger_ingredient` ON `stock_ledger` (`ingredient_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `wastage_log__new` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ingredient_id` integer,
	`quantity` real NOT NULL,
	`reason` text,
	`logged_by` integer NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`ingredient_name_snapshot` text,
	`ingredient_unit_snapshot` text,
	FOREIGN KEY (`ingredient_id`) REFERENCES `ingredients`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`logged_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "wastage_log_quantity_positive" CHECK(`quantity` > 0)
);
--> statement-breakpoint
INSERT INTO `wastage_log__new` (
	`id`, `ingredient_id`, `quantity`, `reason`, `logged_by`, `created_at`,
	`ingredient_name_snapshot`, `ingredient_unit_snapshot`
)
SELECT
	wl.`id`,
	wl.`ingredient_id`,
	wl.`quantity`,
	wl.`reason`,
	wl.`logged_by`,
	wl.`created_at`,
	i.`name`,
	i.`unit`
FROM `wastage_log` AS wl
LEFT JOIN `ingredients` AS i ON i.`id` = wl.`ingredient_id`;
--> statement-breakpoint
DROP TABLE `wastage_log`;
--> statement-breakpoint
ALTER TABLE `wastage_log__new` RENAME TO `wastage_log`;
--> statement-breakpoint
PRAGMA foreign_keys = ON;
