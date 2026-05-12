# Sprint 24 — Loyalty Points System
## Cursor-Ready Prompt

---

You are working on the khaani-peeni Restaurant POS desktop application. Sprints 1 through 23 are complete. This sprint introduces Sprint 24: the Loyalty Points System — a configurable, branch-aware extension of the existing billing, coupon, and customer management modules.

This sprint is purely additive. No existing billing, receipt, coupon, stock, or customer logic is removed or broken. Everything built in Sprints 1 through 23 continues to work exactly as before. All new features are branch-scoped using the branch_id architecture from Sprint 22, respect the offline-first SQLite architecture from Sprint 18, and integrate cleanly into the existing billing screen from Sprint 12, the coupon system from Sprint 16, the customer module from Sprint 15, and the stock deduction system from Sprint 14.

Read this entire prompt completely before writing a single line of code. The loyalty system has precise rules about when points are earned, when they are deducted, and how they interact with the billing calculation. Every rule must be implemented exactly as specified.

---

## Part 1 — Database Schema Additions

### 1.1 New table: loyalty_config

Create a table named loyalty_config that stores the restaurant-wide loyalty system configuration. This table has exactly one row, similar to outlet_config. Columns: id as INTEGER PRIMARY KEY, is_enabled as INTEGER DEFAULT 0 (0 = loyalty system off, 1 = loyalty system on), loyalty_scope as TEXT DEFAULT 'GLOBAL' (either GLOBAL meaning points are shared across all branches on the customers table, or BRANCH meaning points are isolated per branch on the customer_branch_loyalty table), allowed_benefit_types as TEXT NOT NULL DEFAULT 'DISCOUNT,COUPON' (a comma-separated string of enabled benefit types — valid values are DISCOUNT and COUPON — no other values are allowed), max_discount_percentage as INTEGER DEFAULT 0 (stored as percentage multiplied by 100, so 30% is stored as 3000 — this is the maximum combined discount from all discount sources as a percentage of the order subtotal), updated_at.

### 1.2 New table: customer_branch_loyalty

This table is only used when loyalty_scope is set to BRANCH. It stores per-branch loyalty balances for each customer. Columns: id as INTEGER PRIMARY KEY AUTOINCREMENT, customer_id as INTEGER NOT NULL FK → customers.id, branch_id as TEXT NOT NULL FK → branches.id, loyalty_points as INTEGER NOT NULL DEFAULT 0 (current redeemable balance), total_points_earned as INTEGER NOT NULL DEFAULT 0 (lifetime cumulative points earned, never decremented — used for tier calculations), updated_at. Add a UNIQUE constraint on (customer_id, branch_id).

### 1.3 New table: loyalty_transactions

This table is the immutable audit trail of every point change. Columns: id as INTEGER PRIMARY KEY AUTOINCREMENT, customer_id as INTEGER NOT NULL FK → customers.id, branch_id as TEXT NOT NULL FK → branches.id, type as TEXT NOT NULL (either EARN or REVERSE), points as INTEGER NOT NULL (always a positive integer — the sign of the operation is determined by the type field, never store negative points here), reference_type as TEXT NOT NULL DEFAULT 'RECEIPT', reference_id as INTEGER NOT NULL (the receipt id that caused this transaction), created_at. No updated_at — loyalty_transactions are immutable once created.

Add index idx_loyalty_transactions_customer on loyalty_transactions(customer_id, branch_id, created_at).

### 1.4 New table: loyalty_rules

This table stores the configurable rules that define what customers can unlock with their points. Columns: id as INTEGER PRIMARY KEY AUTOINCREMENT, branch_id as TEXT NOT NULL FK → branches.id (rules are always branch-scoped even in GLOBAL scope mode — each branch manages its own rules), name as TEXT NOT NULL (a display name for the rule, e.g. "Free Coke Unlock" or "10% Tier Discount"), type as TEXT NOT NULL (either COUPON or TIER — COUPON means unlocking a specific coupon or free item, TIER means an automatic percentage discount applied based on lifetime points), points_required as INTEGER NOT NULL (for COUPON type: the points balance required and deducted on redemption — for TIER type: the lifetime total_points_earned threshold that must be met), reward_type as TEXT NOT NULL (either COUPON_CODE meaning a specific coupon from the coupons table is unlocked, or FREE_ITEM meaning a specific menu variant is given free), reward_value as TEXT NOT NULL (for COUPON_CODE: the coupon code string from the coupons table — for FREE_ITEM: the variant_id stored as a string — for TIER type: the discount percentage multiplied by 100, e.g. 1000 for 10%), is_active as INTEGER DEFAULT 1, created_at, updated_at.

Add index idx_loyalty_rules_branch on loyalty_rules(branch_id, type, is_active).

### 1.5 Modify existing tables

The customers table already has loyalty_points and total_points_earned columns from Sprint 2. These are used in GLOBAL scope mode. No change needed to the schema — just ensure these columns are used correctly in the logic described below.

Add index idx_customer_branch_loyalty on customer_branch_loyalty(customer_id, branch_id).

---

## Part 2 — Loyalty Configuration UI in Billing Preferences

Inside Restaurant Settings → Billing Preferences, add a new section at the bottom titled "Loyalty Programme" in the yellow color (#F0D080). This section is only accessible to users with CAN_CONFIGURE_SETTINGS permission — meaning Admin only, as established in Sprint 23.

The section contains the following configuration controls:

**Enable Loyalty toggle:** A ToggleSwitch labeled "Enable Loyalty Programme." When off, the entire loyalty system is inactive — no points are earned, no rules are evaluated, and no loyalty options appear in the billing screen. Default is off.

**Loyalty Scope selector:** A pair of styled radio buttons or a segmented toggle with two options: Global (points shared across all branches, stored on customers.loyalty_points) and Branch-Specific (points isolated per branch, stored on customer_branch_loyalty). Show a description below each option explaining the difference. When switching from Global to Branch-Specific or vice versa, the migration logic described in Part 3 runs automatically after confirmation.

Show a ConfirmationModal when the scope is changed: "Changing loyalty scope will migrate all existing loyalty point balances. This process is irreversible. Are you sure?" with the destructive Confirm button.

**Allowed Benefit Types multi-select:** Two checkboxes labeled Discount and Coupon. Both are checked by default. At least one must remain checked — if the user unchecks the last remaining type, show an inline error: "At least one benefit type must be enabled." The allowed_benefit_types field stores the checked values as a comma-separated string.

**Max Combined Discount Percentage:** A NumberInput labeled "Maximum combined discount per order (%)" with min 0 and max 100. Helper text: "This caps the total combined discount from tier discounts, loyalty coupons, and manual discounts. Set to 0 to apply no cap." Stored as the percentage multiplied by 100 in the database.

A Save button for this section. On save, call PUT /api/settings/loyalty-config. Show ChangeAwarenessModal before saving: "These changes will apply to all future billing sessions. Active orders are not affected." Creates an audit log entry LOYALTY_CONFIG_UPDATED.

**Loyalty Rules sub-section:** Below the configuration controls, show a Loyalty Rules section with heading "Loyalty Rules" in the yellow color. This sub-section allows the Admin to create, edit, activate, and deactivate loyalty rules for the active branch.

Show all loyalty rules for the active branch as a table with columns: Rule Name, Type badge (COUPON or TIER), Points Required, Reward, and an Active toggle. An Add Rule button using the accent color appears in the top right of the rules sub-section.

Clicking Add Rule opens the Add Loyalty Rule modal. The modal contains: Name (TextInput, required), Type selector (COUPON or TIER — radio buttons), Points Required (NumberInput, required, minimum 1), Reward Type selector (shown only when Type is COUPON — options are Coupon Code and Free Item), Reward Value input (context-sensitive: if Reward Type is Coupon Code show a TextInput with placeholder "Enter coupon code from Coupons list" with live validation that the code exists in the coupons table and is active; if Reward Type is Free Item show a searchable SelectInput of all active variants from the menu with their item name and price; if Type is TIER show a NumberInput for the discount percentage with % suffix). A Create button.

On submit, call POST /api/loyalty/rules. On success, add the rule to the list and show success toast.

For TIER type rules, show a note in the modal: "Tier discounts are applied automatically during billing when the customer's lifetime points reach the required threshold. The customer does not need to take any action." For COUPON type rules, show: "Customers must have at least [points_required] points available to redeem this reward. Points are deducted upon billing."

Editing a rule opens the same modal pre-filled. Calling PUT /api/loyalty/rules/:id on save. The Active toggle on each rule row immediately saves is_active = 0 or 1 via PATCH /api/loyalty/rules/:id/toggle.

---

## Part 3 — Loyalty Scope Migration Logic

When the Admin changes loyalty_scope from GLOBAL to BRANCH or from BRANCH to GLOBAL, the server must automatically migrate existing point balances after the confirmation modal is accepted.

### GLOBAL to BRANCH migration

For each customer in the customers table who has loyalty_points > 0 or total_points_earned > 0, insert a row into customer_branch_loyalty for every active branch with the following values: loyalty_points = customers.loyalty_points, total_points_earned = customers.total_points_earned. This gives every branch the same starting balance as the global balance. The rationale is that the restaurant owner is switching to branch-specific tracking and it is safer to start each branch with the full balance rather than zero — the owner can manually adjust if needed. After migration, set customers.loyalty_points = 0 and customers.total_points_earned = 0 on all customers (since branch-specific mode no longer uses these columns). Insert a loyalty_transactions EARN row for each migrated balance with reference_type = 'MIGRATION' and reference_id = 0.

### BRANCH to GLOBAL migration

For each customer who has records in customer_branch_loyalty, sum their loyalty_points across all branches and set customers.loyalty_points = that sum. Take the maximum total_points_earned across all their branch records and set customers.total_points_earned = that maximum (since lifetime points should not be double-counted). After migration, delete all rows in customer_branch_loyalty for all customers. Insert a loyalty_transactions EARN row for each migrated balance with reference_type = 'MIGRATION'.

Both migrations run inside a single SQLite transaction. If the transaction fails, roll back completely and return an error to the frontend: "Loyalty scope migration failed. No changes were applied."

---

## Part 4 — Points Earning Logic on Billing

The points earning logic runs as a non-blocking operation after the receipt generation transaction commits, exactly like the stock deduction logic from Sprint 12. It must not block the billing API response. Use setImmediate or process.nextTick to defer it.

### When points are earned

Points are earned when POST /api/orders/:id/bill succeeds and a receipt is generated. Points are only earned when all of the following conditions are true: loyalty_config.is_enabled = 1, the order has a customer_id linked (no loyalty without a customer), and the receipt status is not VOID.

### How many points are earned

points_earned = Math.floor(order_subtotal_after_discount_before_tax / 100)

Where order_subtotal_after_discount_before_tax is the discounted_subtotal value from the billing calculation — specifically the subtotal after all discounts (tier discount, coupon discount, manual discount) are applied but before GST and additional charges are added. This value is already calculated and stored in the receipts table. Divide by 100 because the value is stored in paise and we want 1 point per rupee.

Note: if a loyalty coupon was redeemed during this billing session and points were already deducted for it, the points earned on this bill are calculated from the discounted_subtotal which already reflects the loyalty coupon discount. This means the customer earns points on the net amount they actually paid — no gaming is possible.

### Updating customer points

If loyalty_scope is GLOBAL: increment customers.loyalty_points by points_earned and customers.total_points_earned by points_earned using atomic SQL UPDATE with increment (UPDATE customers SET loyalty_points = loyalty_points + ?, total_points_earned = total_points_earned + ? WHERE id = ?).

If loyalty_scope is BRANCH: upsert into customer_branch_loyalty — if a row exists for (customer_id, active_branch_id), increment loyalty_points and total_points_earned. If no row exists, insert one with loyalty_points = points_earned and total_points_earned = points_earned.

### Loyalty transaction record

After updating the balance, insert a row into loyalty_transactions with type = EARN, points = points_earned, customer_id, branch_id = active branch, reference_type = RECEIPT, reference_id = the new receipt id.

---

## Part 5 — Tier Discount Logic

Tier rules are evaluated at billing time automatically when a customer is linked to the order. They require no action from the cashier — the tier discount is applied silently based on the customer's lifetime points.

When the billing screen opens for an order that has a customer_id, call GET /api/loyalty/customer/:customer_id/status. This endpoint returns the customer's current loyalty_points, total_points_earned (from the correct source depending on loyalty_scope), and a list of applicable tier rules — all TIER-type loyalty_rules for the active branch that are active and where total_points_earned >= points_required. If multiple tier rules qualify, use the one with the highest points_required threshold (the most prestigious tier wins).

The billing screen applies the tier discount as the first discount in the stacking order. The tier discount percentage is extracted from the matched rule's reward_value divided by 100. Show the tier discount as a separate line in the Bill Summary section labeled "Tier Discount ([Rule Name]) — [percentage]%" in the green color with a small crown or star icon to indicate it is a loyalty reward.

The tier discount is applied to the order subtotal before any coupon or manual discount. The stacking logic in the billing calculation is:

Step 1: Start with the raw subtotal.
Step 2: Apply tier discount if applicable: tier_discounted_subtotal = subtotal × (1 - tier_percentage/100).
Step 3: Apply coupon discount (loyalty-based or manual) on the tier_discounted_subtotal.
Step 4: Apply manual predefined discount on the result of step 3.
Step 5: Check max_discount_percentage cap. The combined discount amount from all three steps must not exceed max_discount_percentage % of the original raw subtotal. If the combined discount exceeds the cap, reduce the manual discount in step 4 first to bring the total within cap. If removing the manual discount entirely is still not enough (tier + coupon alone exceed the cap), reduce the coupon discount. Show an inline warning on the billing screen if any discount was reduced due to the cap: "Maximum discount cap of [X]% applied. Some discounts were reduced."
Step 6: Continue with GST and additional charges on the capped discounted subtotal as normal.

The billing calculation pure function from Sprint 12 must be updated to accept an optional tier_discount_percentage parameter and apply the above stacking logic. The server independently recalculates everything as before — the client sends which tier rule applied and the server verifies.

---

## Part 6 — Loyalty Coupon Redemption at Billing

### Eligibility check

When the billing screen opens and a customer is linked, the GET /api/loyalty/customer/:customer_id/status response also includes a list of eligible_coupons — these are all COUPON-type loyalty_rules for the active branch that are active and where the customer's current loyalty_points >= points_required.

### Coupon input dropdown enhancement

The coupon code input on the billing screen (Sprint 12) currently shows a text input where the cashier manually types a code and clicks Apply. Enhance this as follows:

When the cashier clicks into the coupon input field and a customer is linked to the order, show a dropdown panel below the input. The dropdown has two sections separated by a subtle divider:

Section 1 — "Loyalty Rewards" heading in the accent color: lists all eligible loyalty-based coupons from the eligible_coupons list. Each item shows the rule name, the reward description (e.g. "Free Coke" or "15% off coupon"), and the points cost badge (e.g. "1000 pts"). If no loyalty coupons are eligible, show "No loyalty rewards available for this customer" in muted text.

Section 2 — "Manual Coupons" heading in muted text: the cashier can type a coupon code in the input field to apply a regular coupon from the coupons table. This is the existing coupon validation flow from Sprint 16.

Clicking a loyalty coupon from the dropdown selects it. The selection is staged — the coupon is not yet applied and points are not yet deducted. Show the selected loyalty coupon as a tag in the billing screen with its name and points cost, plus a remove button. A note appears below the tag: "Points will be deducted when the bill is generated."

Only one coupon (loyalty-based or manual) can be applied at a time. Selecting a loyalty coupon clears any manually entered coupon and vice versa.

### Loyalty coupon reward execution at bill generation

When the cashier clicks Generate Bill with a loyalty coupon staged, the server performs the following as part of the billing transaction or immediately after:

If reward_type is COUPON_CODE: validate the coupon code from the coupons table using the existing validation logic from Sprint 16. Apply the coupon discount to the billing calculation. Deduct the points_required from the customer's loyalty_points atomically (UPDATE with decrement). Insert a loyalty_transactions row with type = REVERSE, points = points_required, reference_type = RECEIPT, reference_id = new receipt id. The coupon_code is stored on the receipt row as normal.

If reward_type is FREE_ITEM: the variant specified in reward_value is added to the order_items for this order with price_snapshot = 0 and a special flag is_loyalty_reward = 1 (add this boolean column to order_items via a migration, default 0). The item appears on the invoice with ₹0.00 price and a "(Loyalty Reward)" label beside it. It is included in the KOT — not as a separate KOT but added to the existing order's item list so the kitchen sees it. Stock deduction for the free item runs through the normal stock deduction trigger from Sprint 12 — the item is physically prepared and consumes stock even though it costs ₹0. Points are deducted the same way as COUPON_CODE redemption.

### Loyalty coupon vs regular coupon mutual exclusivity

A loyalty coupon and a regular coupon cannot both be applied to the same order. The billing screen enforces this: selecting a loyalty coupon from the dropdown clears any regular coupon input. Entering a regular coupon code clears any selected loyalty coupon. The server also validates this — if both coupon_code and loyalty_rule_id are present in the bill generation request, return a 400 error.

---

## Part 7 — Void and Reopen Handling

### Void receipt — points reversal

When a receipt is voided via POST /api/receipts/:id/void (Sprint 13), the loyalty points reversal runs as a non-blocking best-effort operation after the void transaction commits, exactly like stock handling in Sprint 13.

The reversal logic: look up the loyalty_transactions row(s) with reference_type = RECEIPT and reference_id = this receipt id and type = EARN. For each EARN transaction, insert a new REVERSE transaction with the same points value. Decrement the customer's loyalty_points by the reversed amount atomically. Do not decrement total_points_earned — lifetime points are never reduced, not even on void. If the reversal would cause loyalty_points to go negative (because the customer already spent those points on a subsequent order), allow it — negative loyalty balance is permitted. Log a note in the reversal transaction: "Points went negative due to subsequent redemption before void."

If the voided receipt had a loyalty coupon redeemed (a REVERSE transaction of type loyalty deduction exists for it), restore the points: insert a new EARN transaction for those deducted points so the customer gets them back. This effectively un-redeems the loyalty coupon.

If the voided receipt had a FREE_ITEM loyalty reward, the free item's stock is not automatically restored — this follows the same rule as regular stock on void (Sprint 13 explicitly states stock is not auto-reversed on void and requires manual adjustment). Show a note in the void success toast: "Note: Loyalty points have been reversed. Stock for loyalty reward items must be adjusted manually."

### Reopen and rebill — recalculate from scratch

When a reopened receipt is saved via POST /api/receipts/:id/save-reopened (Sprint 13), the loyalty points system recalculates from scratch:

Step 1 — Reversal: reverse all existing EARN transactions for this receipt (same logic as void reversal above). Also re-grant any REVERSE (deduction) transactions associated with loyalty coupon redemptions on this receipt — so the customer gets their deducted points back temporarily.

Step 2 — Reapplication: after the new bill is generated, run the full points earning logic for the new billing amounts. If a loyalty coupon was applied again in the rebill, deduct points again.

Both steps run as non-blocking best-effort operations after the save transaction commits, consistent with how stock reversal and reapplication works in Sprint 13.

---

## Part 8 — Customer Profile Loyalty Display

The customer detail view in the Customers module (Sprint 15) currently shows a Loyalty Points card in the statistics row with the value from customers.loyalty_points and a "Redemption coming soon" tooltip. This sprint removes the tooltip and wires the card to show real, accurate data.

The Loyalty Points statistics card now shows two values: the current redeemable balance (loyalty_points) as the primary large number in the accent color, and the lifetime points earned (total_points_earned) in smaller muted text below it as "Lifetime: X pts."

In GLOBAL scope mode, read from customers.loyalty_points and customers.total_points_earned directly.

In BRANCH scope mode, read from customer_branch_loyalty for the active branch. If no record exists for this customer in this branch, show 0 for both values.

If loyalty_config.is_enabled = 0, show the Loyalty Points card with the value 0 and a muted note "Loyalty programme is disabled" instead of the points value.

Do not show loyalty transaction history in the customer profile. The statistics card showing current balance and lifetime total is sufficient.

On the customer list table in the Customers module, the Loyalty Points column (already present from Sprint 15) now shows the real balance. Remove the "Redemption coming soon" tooltip from the column header. Add a small coin icon beside each customer's loyalty points value to make it visually distinct.

---

## Part 9 — Invoice Display Rules

Loyalty points earned, loyalty rule names, tier discount names, and loyalty transaction details must NOT appear on the printed invoice (the 80mm thermal print layout from Sprint 12). The invoice remains clean and customer-facing.

The one exception is the FREE_ITEM loyalty reward: the free item must appear on the invoice as a regular line item with the item name, variant name, quantity 1, and a price of ₹0.00 with the label "(Loyalty Reward)" printed beside the item name in parentheses. This is necessary because the customer receives the item and the invoice must account for everything served.

The tier discount and coupon discount appear on the invoice as they already do through the existing discount display in the Totals Block — no special loyalty label is added. The customer sees "Discount" without knowing whether it was tier-based or coupon-based.

---

## Part 10 — API Endpoints for This Sprint

GET /api/settings/loyalty-config — requires ACCESS_SETTINGS permission. Returns the single loyalty_config row. If no row exists (fresh install), returns default values: is_enabled = 0, loyalty_scope = GLOBAL, allowed_benefit_types = DISCOUNT,COUPON, max_discount_percentage = 0.

PUT /api/settings/loyalty-config — requires CAN_CONFIGURE_SETTINGS permission (Admin only). Accepts is_enabled, loyalty_scope, allowed_benefit_types, max_discount_percentage. If loyalty_scope has changed from the current value, triggers the migration described in Part 3 inside a transaction before saving the new config. Creates audit log entry LOYALTY_CONFIG_UPDATED. Returns the updated config.

GET /api/loyalty/customer/:customer_id/status — requires ACCESS_ORDERS permission (cashier and waiter need this during billing). Returns: current loyalty_points, total_points_earned (from the correct source based on loyalty_scope and active branch_id), applicable_tier (the highest matching TIER rule or null), and eligible_coupons (array of COUPON-type rules where loyalty_points >= points_required). Only returns data when loyalty_config.is_enabled = 1. When disabled, returns { enabled: false }.

GET /api/loyalty/rules — requires ACCESS_SETTINGS permission. Returns all loyalty rules for the active branch ordered by type and points_required.

POST /api/loyalty/rules — requires CAN_CONFIGURE_SETTINGS permission. Accepts name, type, points_required, reward_type, reward_value. Validates reward_value: for COUPON_CODE type validates the coupon code exists and is active in the coupons table. For FREE_ITEM type validates the variant_id exists and is active. For TIER type validates reward_value is a valid percentage (1-100 stored as 100-10000). Creates audit log entry LOYALTY_RULE_CREATED. Returns the created rule.

PUT /api/loyalty/rules/:id — requires CAN_CONFIGURE_SETTINGS permission. Partial update. Creates audit log entry LOYALTY_RULE_UPDATED. Returns the updated rule.

PATCH /api/loyalty/rules/:id/toggle — requires CAN_CONFIGURE_SETTINGS permission. Toggles is_active. Creates audit log. Returns the updated rule.

The POST /api/orders/:id/bill endpoint from Sprint 12 must be updated to accept two additional optional fields in the request body: loyalty_rule_id (integer — the id of the loyalty_rule being redeemed as a coupon, if any) and tier_rule_id (integer — the id of the tier rule that was applied, for server-side verification). The server uses these to verify the billing calculation and execute point deductions.

---

## Part 11 — Offline Behavior

Loyalty point earning and deduction run immediately against the local SQLite database, exactly like all other data operations in offline mode. The loyalty_transactions table entries, customer balance updates, and customer_branch_loyalty updates are all written locally during offline operation.

When the system returns to online mode and the sync_events queue is processed (Sprint 18), loyalty data is already consistent in the local database and will be included in the cloud sync payload when a cloud backend is connected in a future version.

No special deferred queue is needed for loyalty — it follows the same offline-first pattern as orders, receipts, and stock.

---

## Part 12 — Billing Screen Integration Summary

The billing screen from Sprint 12 requires the following additions. All additions are conditional on loyalty_config.is_enabled = 1 and the order having a customer_id linked. When loyalty is disabled or no customer is linked, the billing screen looks and behaves exactly as it did before this sprint.

When loyalty is enabled and a customer is linked:

On billing screen open, call GET /api/loyalty/customer/:customer_id/status. Store the result in the billing screen's local state.

If a tier rule applies, show the Tier Discount line in the billing controls right panel between the Discount section and the Additional Charges section. Show it as a read-only applied benefit with the rule name, discount percentage, and a crown icon in the accent color. This cannot be removed by the cashier — tier discounts are automatic.

In the Coupon section, enhance the coupon input as described in Part 6 to show the loyalty coupon dropdown when the input is focused.

In the Bill Summary section, show the tier discount as a separate line item above the regular coupon/discount line. Label it "[Rule Name] — [X]% Tier Discount" in the green color.

If the max_discount_percentage cap is triggered, show the yellow warning message as described in Part 5.

After bill generation, show the points earned in the Billing Confirmation Modal (Sprint 12's success modal): below the Total Amount, add a line "Loyalty Points Earned: +[N] pts" in the accent color with a coin icon. If a loyalty coupon was redeemed, also show "Points Redeemed: -[N] pts" in the muted color. This gives the cashier clear feedback to communicate to the customer.

---

## Part 13 — Migration for is_loyalty_reward Column

Add a new Drizzle migration that adds is_loyalty_reward as INTEGER DEFAULT 0 to the order_items table. All existing rows get the default value of 0. This column is used to flag free items added as loyalty rewards so they can be rendered correctly on the invoice and excluded from billing calculations.

---

## Part 14 — Rules and Constraints

Loyalty points cannot be manually edited through any UI. The only way points change is through loyalty_transactions insertions triggered by billing, void, or reopen events. Enforce this at the API layer — there is no endpoint to directly set a customer's loyalty_points value.

A customer must be linked to an order before any loyalty benefits apply. Orders without a customer_id have no loyalty logic of any kind. This is enforced in GET /api/loyalty/customer/:customer_id/status which requires a valid customer_id, and in the billing server logic which only runs loyalty deductions when customer_id is present on the order.

The REVERSE transaction type for point deductions at redemption time is distinct from the EARN transaction type. A REVERSE transaction inserted at redemption time (when a coupon is applied) is different from a REVERSE transaction inserted at void time (when earning is cancelled). Both use the REVERSE type — the context is understood from the surrounding receipt and billing history.

The free item added as a loyalty reward (FREE_ITEM reward type) must go through the KOT flow normally. It appears in the order_items when the loyalty coupon is redeemed at bill generation time. The existing stock deduction trigger in Sprint 12 runs on it since it is a regular order_item with a valid variant_id. The price_snapshot is 0 but the variant_id and recipe_ingredients are real — the kitchen prepares it and stock is consumed.

All loyalty_rules are branch-scoped regardless of whether loyalty_scope is GLOBAL or BRANCH. This means each branch can have different loyalty rules even in GLOBAL mode. The scope only affects where point balances are stored and counted from.

Do not expose loyalty data in Analytics. The Analytics module (Sprint 17) must not be modified. No loyalty charts, loyalty KPIs, or loyalty trend data is added in this sprint.

Do not modify the invoice print layout for tier discounts or loyalty coupons beyond what is described in Part 9 (the free item line item). The existing invoice remains clean and minimal.

All new database queries in this sprint must be branch-scoped using WHERE branch_id = req.branch.id from the branchContextMiddleware established in Sprint 22.
