-- Sprint 24 Phase 1 — flag added now so Phase 5's FREE_ITEM redemption flow doesn't have to
-- ship its own migration. Existing order_items rows get is_loyalty_reward = 0 by default and
-- nothing else changes for them.
ALTER TABLE `order_items` ADD COLUMN `is_loyalty_reward` integer NOT NULL DEFAULT 0;
