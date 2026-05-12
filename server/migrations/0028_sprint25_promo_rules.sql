-- Sprint 25 — Promo Rules. Auto/manually-applied time/day/effective-date scoped discounts.
--
-- This adds three new tables (promo_rules, promo_rule_categories, promo_rule_items), a new
-- `applied_promo_id` column on `orders`, and snapshot columns on `receipts` for audits.
--
-- Coexists with the existing `discounts` table (HAPPY_HOUR / BOGO subtypes remain intact).
-- No data migration is performed: existing discounts continue to behave exactly as before.

CREATE TABLE IF NOT EXISTS `promo_rules` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `name` text NOT NULL,
  `rule_mode` text NOT NULL DEFAULT 'COMBINED',
  `applicable_days` text,
  `time_from` text,
  `time_to` text,
  `effective_from` text,
  `effective_until` text,
  `applies_to` text NOT NULL DEFAULT 'ALL',
  `excluded_service_modes` text,
  `discount_type` text NOT NULL DEFAULT 'PERCENTAGE',
  `discount_value` integer NOT NULL,
  `application_mode` text NOT NULL DEFAULT 'ONE_BILL',
  `is_active` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_promo_rules_branch` ON `promo_rules`(`branch_id`, `is_active`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `promo_rule_categories` (
  `promo_rule_id` integer NOT NULL REFERENCES `promo_rules`(`id`) ON DELETE CASCADE,
  `category_id` integer NOT NULL REFERENCES `categories`(`id`),
  PRIMARY KEY (`promo_rule_id`, `category_id`)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_promo_rule_categories_promo` ON `promo_rule_categories`(`promo_rule_id`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `promo_rule_items` (
  `promo_rule_id` integer NOT NULL REFERENCES `promo_rules`(`id`) ON DELETE CASCADE,
  `item_id` integer NOT NULL REFERENCES `items`(`id`),
  PRIMARY KEY (`promo_rule_id`, `item_id`)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_promo_rule_items_promo` ON `promo_rule_items`(`promo_rule_id`);--> statement-breakpoint

ALTER TABLE `orders` ADD COLUMN `applied_promo_id` integer REFERENCES `promo_rules`(`id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orders_applied_promo` ON `orders`(`applied_promo_id`);--> statement-breakpoint

ALTER TABLE `receipts` ADD COLUMN `applied_promo_id` integer;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `applied_promo_name` text;
