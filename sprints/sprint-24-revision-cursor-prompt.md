# Sprint 24 — Revision: Discounts, Coupons & Loyalty Deals System
## Complete Replacement Prompt

---

This is a complete replacement of the Sprint 24 loyalty system that was previously implemented. The old loyalty system — including `loyalty_config`, `loyalty_rules`, `customer_branch_loyalty`, `loyalty_transactions`, and all related API endpoints and UI — is being torn out and rebuilt from scratch with a fundamentally different design. At the same time, the discounts and coupons systems are being overhauled with new types and capabilities.

Read everything completely before touching a single file. There is a lot to change, and the order of changes matters.

---

## Step 0 — Things to remove first

Before building anything new, remove the following from the codebase cleanly:

Drop or replace these database tables entirely: `loyalty_config`, `loyalty_rules`, `customer_branch_loyalty`, `loyalty_transactions`. Write a new Drizzle migration that drops these tables and creates the new ones defined below. Do not try to migrate data from the old tables — a clean start is fine.

Remove all existing loyalty-related API endpoints. These were under `/api/loyalty/*` and `/api/settings/loyalty-config`. Delete those route files or clear those route handlers.

Remove the Loyalty Programme section from the Billing Preferences UI in Restaurant Settings. Remove the loyalty coupon dropdown that was added to the billing screen in the previous Sprint 24 implementation. Remove any loyalty-related components from the billing screen.

Remove the `is_loyalty_reward` and `loyalty_gst_base_price` columns that were added to `order_items` in the previous implementation — they are being added back with the same names but as part of a clean migration.

After cleanup, the app should still run fully — orders, billing, receipts, discounts, coupons, and everything from Sprints 1 through 23 must all still work. Confirm this before building anything new.

---

## Part 1 — New Database Schema

Create a new Drizzle migration file (next in sequence after Sprint 23's last migration). This migration creates everything below.

### Table: loyalty_config

One row per branch. Columns: `id` INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` TEXT NOT NULL UNIQUE referencing branches.id, `is_enabled` INTEGER DEFAULT 0 (0 = programme off, 1 = on), `earn_points` INTEGER DEFAULT 1 (how many points the customer earns), `earn_per_amount` INTEGER DEFAULT 1000 (per how many paise spent — so a default of 1 point per ₹10 means earn_points=1 and earn_per_amount=1000), `updated_at`. Add a UNIQUE constraint on `branch_id`.

This is branch-scoped — every branch has its own loyalty config. The earn rate simply means: for every `earn_per_amount` paise in the final paid bill, the customer earns `earn_points` points. Example: earn_points=2, earn_per_amount=10000 means 2 points per ₹100 spent.

### Table: loyalty_deals

Admin-created reward deals that customers can unlock with their points. Columns: `id` INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` TEXT NOT NULL referencing branches.id, `name` TEXT NOT NULL (the deal name, e.g. "Free Coke Float", "Weekend Combo"), `description` TEXT NULLABLE (optional short description shown to cashier), `points_required` INTEGER NOT NULL (points balance the customer must have to be eligible — these points are deducted when the deal is redeemed), `is_active` INTEGER DEFAULT 1, `created_at`, `updated_at`. Add index `idx_loyalty_deals_branch` on `(branch_id, is_active)`.

### Table: loyalty_deal_items

The menu items included in each deal. Each deal can have one or more items. Columns: `id` INTEGER PRIMARY KEY AUTOINCREMENT, `deal_id` INTEGER NOT NULL referencing loyalty_deals.id ON DELETE CASCADE, `variant_id` INTEGER NOT NULL referencing variants.id, `quantity` INTEGER NOT NULL DEFAULT 1. Add a UNIQUE constraint on `(deal_id, variant_id)`.

### Table: loyalty_transactions

Immutable audit trail of every point change for every customer. Columns: `id` INTEGER PRIMARY KEY AUTOINCREMENT, `customer_id` INTEGER NOT NULL referencing customers.id, `branch_id` TEXT NOT NULL referencing branches.id, `type` TEXT NOT NULL — one of EARN, REDEEM, or REVERSE, `points` INTEGER NOT NULL (always a positive integer — the type field determines whether points were added or subtracted), `reference_type` TEXT NOT NULL DEFAULT 'RECEIPT', `reference_id` INTEGER NOT NULL (the receipt id), `notes` TEXT NULLABLE, `created_at`. No `updated_at` — these rows are immutable. Add index `idx_loyalty_tx_customer` on `(customer_id, branch_id, created_at)`.

### Modify: order_items table

Add two columns: `is_loyalty_reward` INTEGER DEFAULT 0 (1 = this item is part of a redeemed loyalty deal, 0 = normal paid item) and `loyalty_gst_base_price` INTEGER DEFAULT 0 (the original variant price in paise, used purely for GST calculation when `is_loyalty_reward = 1`). For all existing rows, these default to 0 — no data change needed.

### Modify: orders table

Add one column: `loyalty_deal_id` INTEGER NULLABLE referencing loyalty_deals.id. This records which deal was applied to this order, if any. Null means no loyalty deal was used. Add index `idx_orders_loyalty_deal` on `(loyalty_deal_id)`.

### Modify: receipts table

Add one column: `loyalty_points_deducted` INTEGER DEFAULT 0. This records how many points were deducted from the customer for a loyalty deal redemption on this receipt. Add one column: `loyalty_points_earned` INTEGER DEFAULT 0. This records how many points the customer earned from this purchase.

### Modify: discounts table

Add these columns: `discount_subtype` TEXT DEFAULT 'STANDARD' — one of STANDARD, BOGO, HAPPY_HOUR. `permission_level` TEXT DEFAULT 'ANY' — either ANY (any staff can apply) or MANAGER (requires a user with Manager or Admin role to apply). `time_from` TEXT NULLABLE (HH:MM format, for Happy Hour only). `time_to` TEXT NULLABLE (HH:MM format, for Happy Hour only). `applicable_days` TEXT NULLABLE (a JSON array of day numbers 0–6 where 0 = Sunday, for Happy Hour only — e.g. "[1,2,3,4,5]" means weekdays only). `bogo_buy_variant_id` INTEGER NULLABLE referencing variants.id (for BOGO: the item the customer must buy). `bogo_get_variant_id` INTEGER NULLABLE referencing variants.id (for BOGO: the item the customer gets free or discounted). `bogo_get_discount_percentage` INTEGER DEFAULT 10000 (for BOGO: the discount on the "get" item, stored as percentage × 100 — default 10000 = 100% free).

Existing discount rows get all new columns set to their defaults. The existing `discount_type` column (FLAT or PERCENTAGE) and all other existing columns stay untouched.

### Modify: coupons table

Add these columns: `per_customer_limit` INTEGER DEFAULT 0 (0 = no per-customer limit, any positive number = max times one customer can use this coupon). Add table `coupon_customer_usage` with columns: `id` INTEGER PRIMARY KEY AUTOINCREMENT, `coupon_id` INTEGER NOT NULL referencing coupons.id, `customer_id` INTEGER NOT NULL, `times_used` INTEGER DEFAULT 0, `updated_at`. Add UNIQUE constraint on `(coupon_id, customer_id)`. Add index `idx_coupon_customer_usage` on `(coupon_id, customer_id)`.

---

## Part 2 — Loyalty Programme: Settings UI

In Restaurant Settings, add a new sub-section called "Loyalty Programme" in the left navigation. Place it below Billing Preferences. It is accessible only to users with `CAN_CONFIGURE_SETTINGS` (Admin only).

### Programme Configuration card

At the top of this section, show a configuration card with these controls:

An Enable Loyalty Programme toggle. When off, nothing loyalty-related appears anywhere else in the app — no points in the orders panel, no deals shown at billing. When on, the rest of the section becomes active.

A Points Earning Rate row with two number inputs side by side: "Earn [X] points for every ₹[Y] spent." The first input (X) defaults to 1, the second (Y) defaults to 10. Both must be positive integers. Helper text: "Example: 1 point per ₹10 means a ₹500 order earns 50 points." Stored as `earn_points` and `earn_per_amount` (Y converted to paise before storing).

A Save Configuration button. On save, call `PUT /api/settings/loyalty-config`. Creates audit log entry `LOYALTY_CONFIG_UPDATED`.

### Loyalty Deals management

Below the configuration card, show a "Loyalty Deals" section with a heading in the yellow colour and an "Add Deal" button in the accent colour.

Show all loyalty deals for the active branch in a card grid — three cards per row. Each card shows the deal name, the points required in a prominent badge, a list of the items in the deal (item name and quantity), and an Active/Inactive toggle. An Edit button and a Delete button (trash icon) sit at the bottom of each card.

**Add Deal modal:** A form with these fields:

Deal Name — required text input. Placeholder: "e.g. Free Soft Drink, Birthday Combo."

Points Required — required number input. Minimum 1. Helper text: "Customers must have at least this many points to see and redeem this deal. These points are deducted when the deal is redeemed at billing."

Description — optional text input for a short note visible to the cashier during billing.

Deal Items section — this is where the admin adds the menu items that are given free as part of the deal. Show an "Add Item" button that opens a searchable variant picker (same pattern as the recipe ingredient picker built in Sprint 14). Each added item shows the variant name, item name, a quantity stepper, and a remove button. At least one item must be added before the deal can be saved.

Below the items list, show a calculated summary: "Deal value: ₹[sum of all item prices × quantities]" — this is informational for the admin and is not stored.

On save, call `POST /api/loyalty/deals`. This creates the loyalty_deal row and all loyalty_deal_items rows in a single transaction. Returns the created deal.

**Edit Deal modal:** Same form, pre-filled. Calls `PUT /api/loyalty/deals/:id`. Items can be added or removed freely.

**Delete Deal:** Confirmation modal. If the deal has been redeemed in any historical order (check orders table for `loyalty_deal_id = this deal's id`), block hard delete and instead soft-disable (`is_active = 0`) with a toast: "This deal has been used in past orders and cannot be deleted. It has been deactivated instead." If no historical usage, hard delete the deal and its deal_items (cascaded).

---

## Part 3 — Loyalty in the Orders Right Panel

This is where the cashier uses the loyalty system during order-taking. The right panel of the POS ordering screen (the cart/order panel) needs a new section that appears only when two conditions are both true: loyalty is enabled in the branch config, and a customer has been linked to the current order.

### Customer loyalty bar

When a customer is linked to the order, show a compact loyalty bar near the top of the right panel, just below the customer's name. The bar shows: a star or gift icon, the customer's name, and their current points balance formatted as "X pts." Keep it compact — one line.

### Loyalty Deals dropdown

Below the loyalty bar, show a section with the label "Loyalty Deals" in muted text. Inside it, a dropdown select element.

The dropdown logic: query all active loyalty deals for this branch. Compare the customer's current points balance against each deal's `points_required`. Only show deals where `customer.loyalty_points >= deal.points_required`. If no deals are eligible, show the dropdown in a disabled state with the placeholder "No eligible deals — [X] pts needed for the next deal." Calculate the gap to the nearest deal the customer has not yet reached and show that gap. If at least one deal is eligible, the dropdown is active with placeholder "Select a loyalty deal to redeem."

Each option in the dropdown shows: deal name and "(costs X pts)" in muted text.

When the cashier selects a deal from the dropdown, the following happens immediately without any extra confirmation:

Each item in the selected deal is added to the order_items list. These items are added with `is_loyalty_reward = 1` and `price_snapshot = 0` (they are free). The `loyalty_gst_base_price` is set to the variant's current price at the time of addition (fetched from the variants table). The `orders.loyalty_deal_id` is updated to record which deal was applied.

In the cart section of the right panel, loyalty deal items appear with a distinct visual treatment: a small "Loyalty Deal" badge next to each item name, the price shown as "₹0.00" with the original price struck through in muted text (e.g. "~~₹100.00~~ ₹0.00"). The items are otherwise treated exactly like normal order items for KOT purposes.

Once a deal is applied, the dropdown changes to show the applied deal name and a small "Remove" button. Clicking Remove removes all loyalty deal items from the order and clears `loyalty_deal_id`. Only one deal can be active per order — applying a new deal first removes the previous one.

The points are NOT deducted from the customer at this stage. Points are deducted only when the bill is generated successfully.

### KOT behaviour for loyalty items

Loyalty deal items are included in the KOT exactly like normal items. They appear on the kitchen display and the printed KOT with the label "(Loyalty)" appended to the item name. The kitchen does not need to know or care that the item is free — they just need to prepare it. If the cashier sends KOT with only loyalty deal items and no paid items, the KOT is sent normally. This is valid.

---

## Part 4 — Billing Calculation for Loyalty Deals

When the cashier generates the bill (the existing `POST /api/orders/:id/bill` endpoint), the following additions apply if `orders.loyalty_deal_id` is not null.

### Price calculation for loyalty items

Loyalty deal items have `price_snapshot = 0` so they contribute ₹0 to the subtotal. They are not discountable — no discount or coupon applies to them. Treat their charged price as ₹0.

### GST calculation for loyalty items

For each order_item where `is_loyalty_reward = 1` and `is_taxable_snapshot = 1`, calculate GST on the `loyalty_gst_base_price` (the original variant price). This GST amount is added to the total bill even though the item itself is free. The formula is: `loyalty_item_gst = loyalty_gst_base_price × (gst_rate / 100)`.

Add all these individual loyalty item GST amounts together. Include the result in the `tax_amount` stored on the receipt. This ensures the restaurant collects GST on goods given as loyalty rewards, as required under Indian GST law.

If the restaurant uses tax mode INCLUSIVE, loyalty items have already-included tax in their `loyalty_gst_base_price`, so extract it using the reverse formula: `included_tax = gst_base_price - (gst_base_price / (1 + rate/100))`. In EXCLUSIVE mode, add the tax on top.

### Zero-rupee bill handling

A bill where all items are loyalty deal items and the total charged amount is ₹0 (plus any GST on those items) is completely valid. Generate the receipt normally. The payment status can be marked as PAID with payment mode "Loyalty" — add "Loyalty Redemption" as a special non-deletable payment mode option at billing time for this case, separate from the admin-managed payment modes. If the total is purely GST on loyalty items, the cashier must collect that GST amount and select a real payment mode for it.

### Points deduction

When the bill is generated successfully, if `loyalty_deal_id` is not null:
- Deduct `deal.points_required` from `customers.loyalty_points`.
- Insert a `loyalty_transactions` row with `type = 'REDEEM'`, `points = deal.points_required`, `reference_type = 'RECEIPT'`, `reference_id = receipt.id`.
- Update `receipts.loyalty_points_deducted = deal.points_required`.

Do all of this inside the same database transaction as the receipt creation. If the transaction rolls back for any reason, the points are not deducted.

### Points earning

After the bill is generated, calculate how many points the customer earned from this order. Earning is based on the paid amount only — loyalty deal items at ₹0 do not contribute to earning. The formula: `points_earned = floor((paid_subtotal_in_paise / loyalty_config.earn_per_amount) × loyalty_config.earn_points)`. If the result is 0, skip the earning step entirely — do not insert a zero-point transaction.

Add `points_earned` to `customers.loyalty_points`. Insert a `loyalty_transactions` row with `type = 'EARN'`, `points = points_earned`. Update `receipts.loyalty_points_earned = points_earned`.

If the same order has a loyalty deal redemption AND earns points, both the deduction and the earning happen in the same transaction. The net balance change is: balance − deducted + earned.

### Void and reversal

When a receipt is voided (the existing void endpoint), if `receipts.loyalty_points_deducted > 0`, restore those points to `customers.loyalty_points` and insert a `loyalty_transactions` row with `type = 'REVERSE'`, `points = loyalty_points_deducted`, `notes = 'Receipt voided'`. If `receipts.loyalty_points_earned > 0`, deduct those earned points and insert a `loyalty_transactions` row with `type = 'REVERSE'`, `points = loyalty_points_earned`, `notes = 'Receipt voided — points earned reversed'`. Both reversals happen in the same transaction as the void. Never let `customers.loyalty_points` go below 0 — if a reversal would cause a negative balance, set it to 0 instead and note the discrepancy in the loyalty_transaction notes.

---

## Part 5 — Billing Screen UI Additions

On the billing screen (the screen the cashier sees before generating the bill), add a small loyalty summary section above the totals block. This section appears only when a customer is linked to the order and loyalty is enabled.

Show: "Customer: [name] — [X] pts" on one line. If a loyalty deal was applied to this order, show on the next line: "Loyalty deal applied: [deal name] — [Y] pts will be deducted on billing." If the order earns points, show on the next line: "Points to earn: ~[estimated earned points] pts." The estimated points use the formula from Part 4 applied to the current subtotal.

On the receipt (both thermal print and the receipt detail view), loyalty deal items show at ₹0 with a "(Loyalty Deal)" suffix on the item name. In the totals block, if any loyalty GST was charged, show it as a separate line: "GST on Loyalty Items: ₹X.XX" so it is clear why GST is charged on a ₹0 item. At the bottom of the receipt, add a loyalty summary line: "Points deducted: [X] | Points earned: [Y] | New balance: [Z] pts."

---

## Part 6 — Discounts System Overhaul

The discounts system already has the table and the basic UI. We are expanding it with three types instead of two, adding a permission level, and adding Happy Hour and BOGO capabilities. The existing Flat and Percentage types stay exactly as they are — only additions, no regressions.

### Three discount subtypes

**Standard (existing):** Flat amount or percentage off the bill. No changes to existing behaviour. Just add the `permission_level` field to the form so Admin can mark some discounts as Manager-approval-required.

**Happy Hour:** A percentage discount that is only valid during a configured time window on configured days of the week. In the Create/Edit Discount form, when the cashier selects Happy Hour as the subtype, additional fields appear: a time range picker (From time and To time using HH:MM format), and a day-of-week multi-select (checkboxes for Mon–Sun). The discount value field accepts a percentage. On the billing screen, Happy Hour discounts that are currently outside their valid time window or day are shown greyed out with a tooltip: "Available [days] from [time] to [time]." Happy Hour discounts within their valid window are highlighted with a small clock badge.

For validating whether a Happy Hour discount is currently active: check the current time against `time_from` and `time_to` using the outlet timezone. Check the current day against `applicable_days`. Both must be true for the discount to be active.

**BOGO (Buy One Get One):** The cashier selects a "buy" variant and a "get" variant. When this discount is applied at billing, the get-variant item's price is reduced by `bogo_get_discount_percentage` (default 100%, meaning fully free). In the Create/Edit Discount form, when BOGO is selected, show two variant pickers: "Customer buys: [picker]" and "Customer gets: [picker]", and a "Get item discount" number input defaulting to 100% (meaning fully free — but the admin can set it to e.g. 50% for half-price instead of fully free).

At the billing screen, when a BOGO discount is applied, the system looks for the "get" variant among the current order items. If it is present, the discount reduces that item's line total by the configured percentage. If the "get" item is not in the order, show a warning: "BOGO discount: [get item name] was not found in this order. Discount may not apply as intended." The cashier can still force-apply it as a manual check-level percentage discount in that case.

### Permission level on all discounts

Every discount (all three subtypes) now has a Permission Level field in the create/edit form: a radio with two options — "Any staff can apply" and "Requires Manager or Admin." When a Cashier or Waiter tries to apply a Manager-required discount at billing, the billing screen shows the discount in the list with a padlock icon. Clicking it shows a prompt: "Manager approval required. Please ask a Manager or Admin to enter their PIN." A PIN input appears. The manager enters their PIN. If the PIN matches any active Manager or Admin user in the branch, the discount is unlocked for this billing session only. The PIN check calls `POST /api/auth/verify-pin` using the same endpoint built in Sprint 23.

### UI changes for discounts in Settings

In the Create Discount form, add:
- A "Discount Subtype" selector with three options: Standard, Happy Hour, BOGO. Standard is the default and keeps the existing form exactly as-is. Happy Hour shows the additional time and day fields. BOGO shows the two variant pickers.
- A "Permission Level" radio at the bottom of the form for all subtypes.

Everything else in the discounts UI stays exactly as it is — the list, the active toggle, the edit and delete flow.

---

## Part 7 — Coupons System Additions

The coupon system already works well. We are adding two things only.

**Per-customer usage limit:** In the Create/Edit Coupon form, add a new field below the existing "Usage Limit" row: "Per-customer limit." A radio with two options: "No limit per customer" (default) and "Limited — [number input] uses per customer." When a coupon is validated at billing (`POST /api/coupons/validate`), if `per_customer_limit > 0` and a customer is linked to the order, check the `coupon_customer_usage` table for how many times this customer has already used this coupon. If `times_used >= per_customer_limit`, return an error: "This coupon has already been used the maximum number of times by this customer." On successful bill generation, upsert a row in `coupon_customer_usage` for this customer and coupon, incrementing `times_used`.

**Max discount cap display improvement:** When the discount type is Percentage, show a live preview below the cap field: "For a ₹500 order, the max discount would be ₹[calculated cap amount]." Update this preview in real time as the cap value changes.

No other changes to the coupons system.

---

## Part 8 — API Endpoints

All endpoints use `branchContextMiddleware` and scope queries to `req.branch.id`.

**GET /api/settings/loyalty-config** — requires `ACCESS_SETTINGS`. Returns the loyalty_config row for the active branch. If no row exists, returns default values (`is_enabled: 0, earn_points: 1, earn_per_amount: 1000`).

**PUT /api/settings/loyalty-config** — requires `CAN_CONFIGURE_SETTINGS`. UPSERTs the loyalty_config row for the active branch (insert if it doesn't exist, update if it does — do not use a plain UPDATE which would silently fail on first save). Creates audit log `LOYALTY_CONFIG_UPDATED`. Returns the saved config.

**GET /api/loyalty/deals** — requires `ACCESS_SETTINGS`. Returns all loyalty deals for the active branch with their deal_items joined (each item shows variant_id, variant_name, item_name, quantity, and current variant price for display). Accepts `?active_only=true` filter.

**POST /api/loyalty/deals** — requires `CAN_CONFIGURE_SETTINGS`. Creates a deal and its items in a transaction. Validates at least one item. Returns the created deal.

**PUT /api/loyalty/deals/:id** — requires `CAN_CONFIGURE_SETTINGS`. Updates deal and replaces its items (delete old deal_items, insert new ones) in a transaction. Returns the updated deal.

**DELETE /api/loyalty/deals/:id** — requires `CAN_CONFIGURE_SETTINGS`. Checks for historical orders using this deal. Hard deletes if none, soft-disables if any. Returns result.

**GET /api/loyalty/eligible-deals/:customerId** — requires `ACCESS_ORDERS`. Returns all active deals for the active branch where `deal.points_required <= customer.loyalty_points`. Also returns the customer's current points balance and the next deal they are closest to unlocking (the cheapest deal they cannot yet afford, with the gap). Used by the orders right panel.

**GET /api/loyalty/customer/:customerId/history** — requires `ACCESS_ORDERS`. Returns all loyalty_transactions for this customer in the active branch, ordered by `created_at` descending. Paginated. Returns each transaction with type, points, receipt reference, and timestamp.

**POST /api/loyalty/deals/:id/toggle** — requires `CAN_CONFIGURE_SETTINGS`. Toggles `is_active`. Returns updated deal.

---

## Part 9 — Customer Profile: Loyalty Points History

In the Customers module, when an Admin opens a customer's detail view, add a "Loyalty Points" section. It shows the customer's current points balance prominently, and below it a transaction history table: Date, Type badge (EARN in green, REDEEM in amber, REVERSE in muted), Points (with + prefix for EARN and − prefix for REDEEM/REVERSE), and a link to the associated receipt. Paginate at 10 rows. If loyalty is disabled, show "Loyalty programme is not enabled for this branch."

Also emit a `LOYALTY_POINTS_UPDATED` Socket.io event via `emitToBranch` after any point change, with payload `{ customer_id, new_balance }`. The customer detail view listens for this and updates the balance display in real time.

---

## Part 10 — What Must Not Break

Every single thing from Sprints 1 through 23 must continue to work exactly as before. The billing calculation, receipt generation, stock deduction, KOT flow, discounts (flat and percentage types), coupon validation, customer management, branch management, staff attendance — all of it untouched.

The existing discount create/edit form must still work for the two existing types. The BOGO and Happy Hour additions are new form branches that appear only when the relevant subtype is selected. No existing discount record is affected.

The existing coupon validation endpoint `POST /api/coupons/validate` must still work with its existing parameters. The per-customer limit check is an addition to this endpoint, not a replacement of its existing logic.

The receipt thermal print format must still work for all existing order types. The loyalty additions to the receipt (the ₹0 line items and the loyalty summary line) are new lines at the end — they do not reformat anything that was already printing.

Do not touch analytics, infrastructure canvas, the branch management system, or any Sprint 21–23 feature.
