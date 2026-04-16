CREATE TABLE `sync_conflicts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`conflict_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` integer NOT NULL,
	`payload` text NOT NULL,
	`resolved` integer DEFAULT 0 NOT NULL,
	`resolution` text,
	`resolved_by` integer,
	`resolved_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_conflicts_conflict_id_unique` ON `sync_conflicts` (`conflict_id`);
