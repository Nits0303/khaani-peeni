# Sprint 16 — Discounts & Coupons Management
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 16. Sprints 1 through 15 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, complete Orders module, complete billing flow, complete Receipts module, complete Stock module, and complete Customers module are all working.

In this sprint your job is to build the Discounts and Coupons management module. This is the admin-facing configuration interface inside Restaurant Settings where the Admin creates, edits, and manages predefined discount rules and coupon codes. The billing screen in Sprint 12 already has the discount selector and coupon code input built and wired to GET /api/discounts and POST /api/coupons/validate — but those endpoints were returning empty data because the management interface to create discounts and coupons did not exist yet. After this sprint, the Admin can create and manage discounts and coupons that immediately become available in the billing flow.

Read this entire prompt carefully before writing anything. Discounts and coupons are financial configuration — every rule about validation, usage limits, and date ranges must be implemented precisely because they directly affect what customers are charged.

---

## Where Discounts and Coupons Live in the UI

Discounts and Coupons management is housed inside the Restaurant Settings page under the Billing Preferences sub-section. In Sprint 5, the Billing Preferences sub-section was built with sections for GST and Tax, Payment Modes, and Additional Charges. In this sprint you are adding two new sections to that same sub-section: a Discounts section and a Coupons section.

The Billing Preferences sub-section already has a left sub-navigation pattern from Sprint 5. Extend it to include two new items: Discounts and Coupons. Alternatively, since Billing Preferences already has multiple sections on a single page, add Discounts and Coupons as two additional clearly-headed sections below Additional Charges on the same Billing Preferences page, separated by dividers. Choose whichever approach integrates more cleanly with what was built in Sprint 5.

Access to this module requires the CAN_CONFIGURE_SETTINGS permission which is already enforced on the Restaurant Settings page.

---

## Discounts Section

### Purpose

Predefined discounts are reusable discount rules that a cashier can select from a dropdown during billing without manually entering values. They save time and ensure consistency. Examples include "Happy Hour — 10% off", "Staff Discount — Flat Rs.50", or "Senior Citizen — 15% off up to Rs.100."

### Discounts List

Show all discounts including both active and inactive ones as a table or card list. Each row shows:

The discount name in white primary text.

The discount type and value description. For FLAT discounts show "Flat Rs.[value]" (converting from stored paise to rupees). For PERCENTAGE discounts show "[value]%" (converting stored value — which is percentage multiplied by 100 — back to the display percentage, so stored 1000 means 10%).

The minimum order amount if set. Show as "Min. order: Rs.[amount]" in muted text. If min_order_amount is 0, show "No minimum" in muted text.

The maximum discount cap if set (for PERCENTAGE discounts). Show as "Cap: Rs.[cap]" in muted text. If null, show "No cap" in muted text.

Which order types it applies to. Show as a badge: ALL, DINE-IN, TAKEAWAY, or DELIVERY. Use appropriate colors: green for ALL, blue for DINE-IN, yellow for TAKEAWAY, amber for DELIVERY.

An Active or Inactive status toggle switch. Clicking the toggle immediately calls PUT /api/discounts/:id with the new is_active value. No confirmation needed for toggling active status. Show Saving and Saved inline feedback.

An Edit button (pencil icon).

A Delete button (trash icon).

If no discounts exist, show the empty state: a tag icon in muted color with the message "No discounts configured. Create your first discount to offer customers savings at billing." with a Create Discount button below.

An Add Discount button using the accent color in the top right of the section.

### Add Discount Modal

The Add Discount modal has the title "Create Discount" and contains the following fields:

Discount Name — TextInput, required. Placeholder: "e.g. Happy Hour, Staff Discount, Weekend Special." This is what cashiers see in the dropdown during billing so make it descriptive.

Discount Type — a pair of styled radio buttons or a segmented toggle with two options: Flat Amount and Percentage. Default to Flat Amount.

Discount Value — NumberInput, required. The label and suffix change based on the selected type: for Flat Amount, show "Rs." as a prefix; for Percentage, show "%" as a suffix. Validate that the value is greater than zero. For Percentage, validate that the value is between 0.01 and 100. Store internally as value multiplied by 100 (so Rs.50 is stored as 5000 paise, and 10% is stored as 1000).

Minimum Order Amount — NumberInput, optional, default 0. Show "Rs." as a prefix. Helper text: "Discount only applies when order subtotal is at or above this amount. Leave at 0 for no minimum." Store as paise.

Maximum Discount Cap — NumberInput, optional. Only show this field when Percentage is selected as the Discount Type. Show "Rs." as a prefix. Helper text: "Maximum rupee amount that can be discounted even if the percentage would be higher. Leave blank for no cap." Store as paise. When Flat Amount is selected, this field is hidden and its value is set to null.

Applies To — SelectInput with four options: All Orders, Dine-in Only, Takeaway Only, Delivery Only. Default to All Orders. Store as ALL, DINE_IN, TAKEAWAY, DELIVERY respectively.

A live preview section below the fields showing an example of how this discount would work. The preview updates dynamically as the user changes the fields. Show: "Example: For an order of Rs.500, this discount would give Rs.[calculated amount] off, making the total Rs.[final amount]." Use Rs.500 as the example order amount. For percentage discounts with a cap, show both the raw calculated amount and the capped amount if the cap is lower than the raw calculated amount.

A Create Discount button using the accent color. Disabled until all required fields are valid. On submit, call POST /api/discounts. On success, close the modal, add the new discount to the list immediately, and show a success toast: "Discount created successfully."

### Edit Discount Modal

Clicking the Edit button opens the Edit Discount modal with the title "Edit Discount — [Name]". All fields are pre-filled with the current values. The same validation rules apply as Add. A Save Changes button. On submit, call PUT /api/discounts/:id. On success, update the row immediately and show a success toast: "Discount updated."

### Delete Discount

When the Delete button is clicked on a discount, show the ConfirmationModal with title "Delete Discount", description "This discount will be permanently deleted. It will no longer be available in the billing screen.", and the destructive Confirm button. On confirm, call DELETE /api/discounts/:id. On success, remove the discount from the list and show a success toast: "Discount deleted."

Note: Discounts are not referenced by ID in receipts — the receipts table stores the discount_type and discount_value as snapshots at billing time, not the discount_id. Therefore discounts can always be hard deleted without affecting historical receipts. Enforce this on the server: always hard delete, never soft delete.

---

## Coupons Section

### Purpose

Coupons are code-based discounts that customers redeem by entering a code during billing. Unlike predefined discounts which are selected by the cashier, coupons require the customer or cashier to enter a specific code. They support usage limits, date ranges, and all the same value types as discounts.

### Coupons List

Show all coupons including both active and inactive ones as a table or card list. Each row shows:

The coupon code in white primary text, styled in a monospace font or with a subtle code-like appearance (slight background, rounded corners) so it reads distinctly from regular text.

The discount type and value description using the same format as discounts.

The usage statistics: "Used [times_used] / [max_uses] times" for limited coupons and "Used [times_used] times (unlimited)" for coupons with no usage limit. Show times_used in the accent color when it equals max_uses (fully used up) and in the green color otherwise.

The validity period. If both valid_from and valid_until are null, show "Always valid" in muted text. If only valid_until is set, show "Expires [date]" — use the green color if the expiry is in the future and the red color if it is already past. If only valid_from is set, show "Valid from [date]". If both are set, show "[from date] — [until date]."

The minimum order amount if set, same format as discounts.

An Active or Inactive status toggle. Same immediate save behavior as discounts.

An Edit button and a Delete button.

If no coupons exist, show the empty state: a ticket icon in muted color with the message "No coupons configured. Create coupon codes to offer targeted discounts to customers." with a Create Coupon button below.

An Add Coupon button using the accent color in the top right of the section.

Show a summary statistics row above the coupons list: "Total Coupons: [count] · Active: [count] · Expired: [count] · Fully Used: [count]." These counts are derived from the loaded coupon data on the frontend.

### Add Coupon Modal

The Add Coupon modal has the title "Create Coupon" and contains the following fields:

Coupon Code — TextInput, required. Placeholder: "e.g. WELCOME10, SUMMER25, STAFF50." The code is automatically converted to uppercase as the user types — no lowercase coupon codes are allowed. Validate uniqueness in real time using a debounced check against existing coupon codes. Show a green checkmark when the code is available and a red error "This coupon code is already in use." when it is taken. The uniqueness check calls GET /api/coupons/check-code?code=[code].

Discount Type — same Flat Amount or Percentage toggle as discounts.

Discount Value — same NumberInput as discounts with the appropriate prefix or suffix.

Minimum Order Amount — same as discounts.

Maximum Discount Cap — same as discounts, only visible for Percentage type.

Usage Limit — a toggle with two states: Unlimited (default) and Limited. When Limited is selected, show a NumberInput for the maximum number of uses. Must be a positive integer of at least 1. Show helper text: "Coupon will be automatically deactivated after this many uses." When Unlimited is selected, max_uses is stored as null.

Validity Period — two optional date pickers side by side labeled "Valid From" and "Valid Until." Both are optional. Validate that if both are set, Valid Until must be after Valid From. Show a helper note: "Leave blank for no date restrictions. The coupon will be valid indefinitely." Use date inputs that respect the outlet configured timezone.

A live preview section showing the same example calculation as discounts with the current values.

A Create Coupon button. On submit, call POST /api/coupons. On success, close the modal, add the coupon to the list immediately, and show a success toast: "Coupon created successfully."

### Edit Coupon Modal

The Edit Coupon modal has the same fields as Add Coupon pre-filled. One important rule: the Coupon Code field is read-only in edit mode. Once a coupon code is created it cannot be changed — codes are permanent identifiers. Show the code as a non-editable display field with a note: "Coupon codes cannot be changed after creation." in muted text. All other fields can be edited.

Additionally, show the current usage statistics in the modal as a read-only display: "This coupon has been used [times_used] times." This gives the admin context when editing limits or dates.

Call PUT /api/coupons/:id on save. On success, update the coupon in the list immediately and show a success toast: "Coupon updated."

### Delete Coupon

When the Delete button is clicked on a coupon, show the ConfirmationModal with title "Delete Coupon", description "This coupon will be permanently deleted. It will no longer be accepted at billing. Historical receipts that used this coupon will not be affected.", and the destructive Confirm button.

On confirm, call DELETE /api/coupons/:id. On success, remove from the list and show a success toast: "Coupon deleted."

Like discounts, coupons are not linked to receipts by foreign key — the receipts table stores the coupon_code as a text snapshot. Therefore coupons can always be hard deleted. Enforce hard delete on the server.

### Coupon Usage Tracking Display

Add a small usage indicator on each coupon row. For limited coupons, show a progress bar below the usage statistics text. The progress bar fills from left to right as times_used increases toward max_uses. When times_used equals max_uses, the progress bar is completely filled and shown in the red color. The bar uses the accent color for in-progress fill and the card background for the empty portion. This gives the Admin a quick visual of how close each coupon is to its usage limit.

---

## Completing the Billing Screen Integration

The billing screen in Sprint 12 uses GET /api/discounts and POST /api/coupons/validate which have been returning empty data. Now that this management module is built, verify the following integrations:

The discount dropdown in the billing screen calls GET /api/discounts with the order_type query parameter. Ensure the endpoint correctly filters discounts by applies_to. Test that a Dine-in order only shows discounts with applies_to = DINE_IN or ALL, a Takeaway order only shows discounts with applies_to = TAKEAWAY or ALL, and a Delivery order only shows discounts with applies_to = DELIVERY or ALL.

The coupon validation in the billing screen calls POST /api/coupons/validate. Verify all six validation rules are working correctly now that coupons can actually be created: active status check, date range check, usage count check, minimum order amount check. Ensure the times_used increment in the receipt generation transaction (Sprint 12 Step 5) correctly increments the counter atomically.

---

## API Endpoints for This Sprint

GET /api/discounts — requires ACCESS_SETTINGS permission. Already implemented in Sprint 12 but may have been a stub. Fully implement it now. Accepts optional order_type query parameter (DINE_IN, TAKEAWAY, DELIVERY). If order_type is provided, returns only discounts where applies_to = order_type OR applies_to = ALL. If not provided, returns all active discounts. Returns discounts ordered by name.

POST /api/discounts — requires CAN_CONFIGURE_SETTINGS permission. Accepts name, discount_type (FLAT or PERCENTAGE), value (stored times 100), min_order_amount (stored times 100, default 0), max_discount_cap (stored times 100, nullable), applies_to (default ALL). Validates value is greater than 0. For PERCENTAGE, validates value (before multiplying by 100) is between 0.01 and 100. Creates audit log entry DISCOUNT_CREATED. Returns the created discount.

PUT /api/discounts/:id — requires CAN_CONFIGURE_SETTINGS permission. Accepts any subset of the discount fields. Partial update. Creates audit log entry DISCOUNT_UPDATED. Returns the updated discount.

DELETE /api/discounts/:id — requires CAN_CONFIGURE_SETTINGS permission. Hard delete always. Creates audit log entry DISCOUNT_DELETED. Returns success.

GET /api/coupons — requires ACCESS_SETTINGS permission. Returns all coupons ordered by created_at descending. Includes all fields. Does not filter — the admin sees all coupons regardless of active status or date range.

GET /api/coupons/check-code — requires authentication (any logged-in user). Accepts code as a query parameter. Returns whether the code is already in use (true or false) and if in use returns the existing coupon id so the frontend can block submission.

POST /api/coupons — requires CAN_CONFIGURE_SETTINGS permission. Accepts code (automatically uppercased on server), discount_type, value, min_order_amount, max_discount_cap, max_uses (nullable), valid_from (nullable ISO datetime), valid_until (nullable ISO datetime). Validates code uniqueness. Validates value is greater than 0. If both valid_from and valid_until are provided, validates valid_until is after valid_from. Creates with times_used = 0. Creates audit log entry COUPON_CREATED. Returns the created coupon.

PUT /api/coupons/:id — requires CAN_CONFIGURE_SETTINGS permission. Accepts any subset of coupon fields except code (code is immutable). Partial update. If max_uses is updated to a value less than or equal to the current times_used, show a warning on the server response but still allow the update — the admin may be intentionally closing out a coupon. Creates audit log entry COUPON_UPDATED. Returns the updated coupon.

DELETE /api/coupons/:id — requires CAN_CONFIGURE_SETTINGS permission. Hard delete always. Creates audit log entry COUPON_DELETED. Returns success.

POST /api/coupons/validate — requires CAN_CREATE_ORDER permission. Already implemented in Sprint 12 but verify it covers all rules: is_active check, valid_from check (current time must be after valid_from if set), valid_until check (current time must be before valid_until if set), times_used less than max_uses check (if max_uses is not null), min_order_amount check (submitted order_amount must be at or above min_order_amount). Returns the calculated discount amount in paise if all checks pass, or a specific error code and human-readable message if any check fails. Does not increment times_used — that only happens in the receipt generation transaction.

---

## Audit Logging

Every create, update, and delete action on discounts and coupons must create an audit_log entry. For discount updates, store the old discount values in old_value and the new values in new_value as JSON. For coupon updates, do the same. These audit entries are visible in the Audit and Activity Logs sub-section of Restaurant Settings built in Sprint 5.

---

## What the App Should Look Like After This Sprint

When the Admin navigates to Restaurant Settings and opens Billing Preferences, they see the existing sections (GST and Tax, Payment Modes, Additional Charges) and two new sections below them: Discounts and Coupons.

In the Discounts section, the Admin can click Add Discount and create a new discount with a name, type, value, minimum order amount, optional cap, and order type scope. The live preview updates as fields are filled. After creation, the discount appears in the list. The active toggle works immediately.

In the Coupons section, the Admin can click Add Coupon and create a new coupon with a code (auto-uppercased, uniqueness checked in real time), type, value, usage limit, and validity dates. The usage progress bar shows on the coupon row. After creation, the coupon appears in the list.

In the billing screen (Sprint 12), the discount dropdown now shows the created discounts filtered by order type. A cashier billing a Dine-in order sees only Dine-in and All Orders discounts. Selecting a discount shows the calculated amount in green.

The coupon code entry in the billing screen now correctly validates against real coupons. Entering an expired coupon shows the specific expired error. Entering a coupon with a usage limit already hit shows the usage limit error. Entering a valid coupon shows the discount amount.

After a bill is generated with a coupon, the times_used count on that coupon increments by 1 and the progress bar in the Coupons management view updates accordingly on the next refresh.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

Coupon codes must always be stored and compared in uppercase. The server must uppercase the code on POST /api/coupons before inserting it, and must uppercase the submitted code on POST /api/coupons/validate before looking it up. This prevents case mismatch issues where "welcome10" and "WELCOME10" would be treated as different codes.

Discount values and coupon values are always stored in paise (multiplied by 100). For percentage discounts and coupons, the percentage itself is stored multiplied by 100 (so 10% is stored as 1000). The display layer must always divide by 100 before showing the user-facing value. The billing calculation in Sprint 12 must use the correct divisor (divide by 10000 for percentage calculations since the stored value is percentage multiplied by 100 and the amount is also in paise).

Hard deletes on discounts and coupons are always safe because receipts store text snapshots of the discount_type, discount_value, and coupon_code at billing time — they do not store foreign key references to the discounts or coupons tables. Verify this is correctly implemented in the receipts table schema from Sprint 2.

The coupon validation endpoint must use the outlet configured timezone when comparing valid_from and valid_until against the current time. Do not use the server's local timezone or raw UTC for date comparisons — always convert to the outlet timezone for consistency.

The times_used increment in the receipt generation transaction from Sprint 12 must be implemented as a SQL UPDATE with an atomic increment (UPDATE coupons SET times_used = times_used + 1 WHERE code = ?) rather than a read-then-write pattern. This prevents race conditions when two simultaneous billing operations use the same coupon code.

Do not build the Analytics module or the Local Sync Server architecture in this sprint. Those are built in Sprints 17 and 18 respectively.
