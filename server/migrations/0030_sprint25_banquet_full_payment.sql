-- Sprint 25 (revision): capture full banquet bill amount + multiple receipts per booking.
-- A new `total_amount` column stores the agreed full payment value in paise; the
-- existing `banquet_receipts` table continues to hold every collected payment
-- (advance, mid, final), so "paid_so_far" stays derivable as SUM(amount).

ALTER TABLE `banquet_bookings` ADD COLUMN `total_amount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint

-- Legacy back-fill: existing bookings get total = whatever advance was already
-- recorded against them, so their outstanding starts at 0 and they don't appear
-- as "Unpaid" after the upgrade.
UPDATE `banquet_bookings`
SET `total_amount` = `advance_amount`
WHERE `total_amount` = 0 AND `advance_amount` > 0;
