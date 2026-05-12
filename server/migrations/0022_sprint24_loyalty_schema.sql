-- Sprint 24 Phase 1 — Loyalty Points System: schema additions.
-- This migration is purely additive and does not modify any existing column or row beyond
-- adding `total_points_earned` to `customers` (which the Sprint 24 spec assumed already existed
-- but Sprint 2 never actually shipped). All loyalty data is branch-scoped per Sprint 22 rules.

-- 1) Sprint 2 lifetime-points column that was specified but never delivered. Branch-scoped mode
--    keeps this column at 0 and uses customer_branch_loyalty.total_points_earned instead.
ALTER TABLE `customers` ADD COLUMN `total_points_earned` integer NOT NULL DEFAULT 0;--> statement-breakpoint

-- 2) Branch-scoped loyalty configuration. Exactly one row per branch (per Sprint 22 — the spec's
--    "single global row" assumption breaks multi-branch isolation). UPSERT semantics on PUT.
--    `points_per_rupee_x100`: earn rate as points-per-rupee × 100 (default 100 = 1 pt per ₹1).
--    `max_discount_percentage`: stored as percentage × 100 (e.g. 30% → 3000) — the UI collects
--    raw 0–100 and the server multiplies on save.
--    `allowed_benefit_types`: comma-separated subset of TIER,COUPON. Note: the spec used DISCOUNT
--    here but the rules table uses TIER for the same concept — we use TIER everywhere.
CREATE TABLE IF NOT EXISTS `loyalty_config` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `is_enabled` integer NOT NULL DEFAULT 0,
  `loyalty_scope` text NOT NULL DEFAULT 'GLOBAL',
  `allowed_benefit_types` text NOT NULL DEFAULT 'TIER,COUPON',
  `points_per_rupee_x100` integer NOT NULL DEFAULT 100,
  `max_discount_percentage` integer NOT NULL DEFAULT 0,
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `loyalty_config_branch_unique` ON `loyalty_config`(`branch_id`);--> statement-breakpoint

-- 3) Per-branch customer balances (only used when loyalty_scope = BRANCH). Otherwise reads/writes
--    go to customers.loyalty_points / customers.total_points_earned.
CREATE TABLE IF NOT EXISTS `customer_branch_loyalty` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `customer_id` integer NOT NULL REFERENCES `customers`(`id`),
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `loyalty_points` integer NOT NULL DEFAULT 0,
  `total_points_earned` integer NOT NULL DEFAULT 0,
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `customer_branch_loyalty_unique` ON `customer_branch_loyalty`(`customer_id`, `branch_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_customer_branch_loyalty` ON `customer_branch_loyalty`(`customer_id`, `branch_id`);--> statement-breakpoint

-- 4) Immutable audit trail for every point change. `type` is EARN or REVERSE; `reason` (sprint
--    follow-up to disambiguate REVERSE contexts — spec Flag 11) carries one of:
--    EARN_BILL, REDEMPTION, VOID_REVERSAL, MIGRATION_IN, MIGRATION_OUT, REOPEN_REVERSAL.
--    `reference_id` is nullable so MIGRATION rows don't have to fake a 0 receipt id.
CREATE TABLE IF NOT EXISTS `loyalty_transactions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `customer_id` integer NOT NULL REFERENCES `customers`(`id`),
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `type` text NOT NULL,
  `points` integer NOT NULL,
  `reference_type` text NOT NULL DEFAULT 'RECEIPT',
  `reference_id` integer,
  `reason` text NOT NULL DEFAULT 'EARN_BILL',
  `created_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_loyalty_transactions_customer` ON `loyalty_transactions`(`customer_id`, `branch_id`, `created_at`);--> statement-breakpoint

-- 5) Branch-scoped loyalty rules. Each branch manages its own rules even in GLOBAL scope mode.
--    `type`: COUPON or TIER. `reward_type`: COUPON_CODE, FREE_ITEM, or TIER_PERCENT.
--    `reward_value`:
--      - COUPON_CODE → coupon code string from coupons table
--      - FREE_ITEM → variant_id stored as string
--      - TIER_PERCENT → percentage × 100 (e.g. 1000 = 10%)
CREATE TABLE IF NOT EXISTS `loyalty_rules` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `branch_id` text NOT NULL REFERENCES `branches`(`id`),
  `name` text NOT NULL,
  `type` text NOT NULL,
  `points_required` integer NOT NULL,
  `reward_type` text NOT NULL,
  `reward_value` text NOT NULL,
  `is_active` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_loyalty_rules_branch` ON `loyalty_rules`(`branch_id`, `type`, `is_active`);
