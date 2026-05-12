-- Sprint 24 Revision — replace the old tier/coupon-rule loyalty system with a deal-based one,
-- and extend discounts/coupons with the new subtype/per-customer features.
--
-- This migration is destructive for the OLD loyalty data (loyalty_config, loyalty_rules,
-- customer_branch_loyalty, loyalty_transactions). The replacement Sprint 24 spec explicitly
-- calls for a clean start; production data on those tables was tied to a different reward
-- model (TIER discounts, COUPON_CODE/FREE_ITEM rules) that the new system does not honor.
--
-- We do retain `customers.loyalty_points` so that any historical balances on customer rows
-- continue to apply. The new earn/deduct logic uses that exact column.

-- 1) Drop the old loyalty tables. SQLite cascades dependent FKs because we don't enforce them.
DROP TABLE IF EXISTS `loyalty_transactions`;--> statement-breakpoint
DROP TABLE IF EXISTS `loyalty_rules`;--> statement-breakpoint
DROP TABLE IF EXISTS `customer_branch_loyalty`;--> statement-breakpoint
DROP TABLE IF EXISTS `loyalty_config`;--> statement-breakpoint

-- 2) Drop the columns added by the previous Sprint 24 migrations. We re-add the renamed/expanded
--    versions below as part of this same migration, so a freshly-set-up DB ends in the right
--    final shape regardless of whether the previous migrations had run.
ALTER TABLE `order_items` DROP COLUMN `is_loyalty_reward`;--> statement-breakpoint
ALTER TABLE `receipts` DROP COLUMN `tier_rule_id`;--> statement-breakpoint
ALTER TABLE `receipts` DROP COLUMN `tier_discount_amount`;--> statement-breakpoint
ALTER TABLE `receipts` DROP COLUMN `tier_discount_percentage_x100`;--> statement-breakpoint
ALTER TABLE `customers` DROP COLUMN `total_points_earned`;--> statement-breakpoint

-- 3) New per-branch loyalty configuration. The earn rate is expressed as
--    "earn_points per earn_per_amount paise" so admins can configure both halves of the rate
--    without floating-point math. Default is 1 pt per ₹10 (= 1000 paise).
CREATE TABLE IF NOT EXISTS `loyalty_config` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `is_enabled` integer NOT NULL DEFAULT 0,
  `earn_points` integer NOT NULL DEFAULT 1,
  `earn_per_amount` integer NOT NULL DEFAULT 1000,
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `loyalty_config_branch_unique` ON `loyalty_config`(`branch_id`);--> statement-breakpoint

-- 4) Loyalty deals — admin-curated reward bundles. Each deal can include one or more menu
--    variants and costs a fixed number of points to redeem.
CREATE TABLE IF NOT EXISTS `loyalty_deals` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `name` text NOT NULL,
  `description` text,
  `points_required` integer NOT NULL,
  `is_active` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_loyalty_deals_branch` ON `loyalty_deals`(`branch_id`, `is_active`);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `loyalty_deal_items` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `deal_id` integer NOT NULL REFERENCES `loyalty_deals`(`id`) ON DELETE CASCADE,
  `variant_id` integer NOT NULL REFERENCES `variants`(`id`),
  `quantity` integer NOT NULL DEFAULT 1
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `loyalty_deal_items_unique` ON `loyalty_deal_items`(`deal_id`, `variant_id`);--> statement-breakpoint

-- 5) Immutable point-change log. `type` is EARN / REDEEM / REVERSE; `points` is always a
--    positive integer (the type tells you the sign). `reference_id` is the receipt that
--    triggered the row; `notes` carries human-readable context (e.g. "Receipt voided").
CREATE TABLE IF NOT EXISTS `loyalty_transactions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `customer_id` integer NOT NULL REFERENCES `customers`(`id`),
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `type` text NOT NULL,
  `points` integer NOT NULL,
  `reference_type` text NOT NULL DEFAULT 'RECEIPT',
  `reference_id` integer NOT NULL,
  `notes` text,
  `created_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_loyalty_tx_customer` ON `loyalty_transactions`(`customer_id`, `branch_id`, `created_at`);--> statement-breakpoint

-- 6) Order-side flags for redeemed loyalty deals. `is_loyalty_reward = 1` indicates the row
--    is a free deal item; `loyalty_gst_base_price` is the variant's price at the time it was
--    added to the order, used purely for GST calculation since `price_snapshot` is forced to 0.
ALTER TABLE `order_items` ADD COLUMN `is_loyalty_reward` integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE `order_items` ADD COLUMN `loyalty_gst_base_price` integer NOT NULL DEFAULT 0;--> statement-breakpoint

-- 7) `orders.loyalty_deal_id` records which deal (if any) was redeemed for the order. NULL means
--    no deal was applied. Only one deal can be active per order at a time.
ALTER TABLE `orders` ADD COLUMN `loyalty_deal_id` integer REFERENCES `loyalty_deals`(`id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orders_loyalty_deal` ON `orders`(`loyalty_deal_id`);--> statement-breakpoint

-- 8) Receipt-side loyalty totals. Both default to 0 so existing rows read identically.
ALTER TABLE `receipts` ADD COLUMN `loyalty_points_deducted` integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `loyalty_points_earned` integer NOT NULL DEFAULT 0;--> statement-breakpoint

-- 9) Discount subtypes & permission level. Existing rows fall into STANDARD / ANY by default,
--    so existing FLAT/PERCENTAGE discounts continue to behave exactly as before.
ALTER TABLE `discounts` ADD COLUMN `discount_subtype` text NOT NULL DEFAULT 'STANDARD';--> statement-breakpoint
ALTER TABLE `discounts` ADD COLUMN `permission_level` text NOT NULL DEFAULT 'ANY';--> statement-breakpoint
ALTER TABLE `discounts` ADD COLUMN `time_from` text;--> statement-breakpoint
ALTER TABLE `discounts` ADD COLUMN `time_to` text;--> statement-breakpoint
ALTER TABLE `discounts` ADD COLUMN `applicable_days` text;--> statement-breakpoint
ALTER TABLE `discounts` ADD COLUMN `bogo_buy_variant_id` integer REFERENCES `variants`(`id`);--> statement-breakpoint
ALTER TABLE `discounts` ADD COLUMN `bogo_get_variant_id` integer REFERENCES `variants`(`id`);--> statement-breakpoint
ALTER TABLE `discounts` ADD COLUMN `bogo_get_discount_percentage` integer NOT NULL DEFAULT 10000;--> statement-breakpoint

-- 10) Coupon per-customer limit + per-customer usage table.
ALTER TABLE `coupons` ADD COLUMN `per_customer_limit` integer NOT NULL DEFAULT 0;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `coupon_customer_usage` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `coupon_id` integer NOT NULL REFERENCES `coupons`(`id`),
  `customer_id` integer NOT NULL REFERENCES `customers`(`id`),
  `times_used` integer NOT NULL DEFAULT 0,
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `coupon_customer_usage_unique` ON `coupon_customer_usage`(`coupon_id`, `customer_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_coupon_customer_usage` ON `coupon_customer_usage`(`coupon_id`, `customer_id`);
