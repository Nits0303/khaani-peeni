-- Sprint 24 Phase 3 — record tier discount on receipts so audit/history can show it without
-- having to reconstruct from loyalty_transactions. All three columns are nullable / default 0
-- so existing receipts read identically to before.

ALTER TABLE `receipts` ADD COLUMN `tier_rule_id` integer REFERENCES `loyalty_rules`(`id`);--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `tier_discount_amount` integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `tier_discount_percentage_x100` integer NOT NULL DEFAULT 0;
