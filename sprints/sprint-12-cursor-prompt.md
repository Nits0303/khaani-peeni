# Sprint 12 — Billing Flow & Receipt Generation
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 12. Sprints 1 through 11 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, and the complete Orders module including order creation, POS menu view, KOT flow, Add to List modal, order lifecycle management, and HISTORY tab are all working.

In this sprint your job is to build the complete billing flow and receipt generation system. This is the financial heart of the application. It starts from the Generate Bill button on a COMPLETED order, walks the cashier through discount application, coupon validation, payment mode selection, and payment status confirmation, then generates an immutable receipt record, triggers automatic stock deduction, releases the table, and produces a thermal-print-formatted invoice preview.

After this sprint a cashier can fully complete a customer transaction from start to finish, a receipt is generated and locked in the database, and the 80mm invoice preview opens ready to send to the OS print dialog.

Read this entire prompt carefully before writing anything. Billing is the most financially sensitive flow in the application. Every rule about price snapshots, tax calculation modes, rounding, atomicity, and receipt immutability must be implemented with zero tolerance for shortcuts.

---

## Billing Screen Access

The billing screen is accessed by clicking the Generate Bill button on a COMPLETED order. This button was built as a placeholder in Sprint 11. In this sprint you replace that placeholder with full navigation to the billing screen.

The billing screen is a dedicated full-page view that replaces the main content area. The sidebar remains visible. The billing screen has its own back button in the top left that returns to the active order view without generating a bill. No data is lost by going back — the order remains COMPLETED and the cashier can return to billing later.

Only users with CAN_MARK_ORDER_COMPLETED permission can access the billing screen. This is the same permission used to mark orders complete and generate bills. Enforce this on both the frontend navigation guard and the POST /api/orders/:id/bill API endpoint.

---

## Billing Screen Layout

The billing screen is a two-panel layout. The left panel shows the complete order summary. The right panel shows the billing controls.

### Left Panel — Order Summary

The left panel uses the card background color. It shows a read-only summary of everything the customer ordered.

At the top of the left panel show the order context: the table name for dine-in, the customer name or reference for takeaway and delivery, the order type badge, and the Order ID in muted text.

Below the context, show the complete list of all non-cancelled order items. Group items by KOT batch with small batch headers showing the KOT number and sent time in muted text. For each item show the item name bold, variant name in muted text below it, any modifiers listed below the variant in muted text with their prices, the quantity, the unit price from the price_snapshot, and the line total. Show a small GST indicator label in the blue color beside taxable items.

At the bottom of the left panel show a subtotal line: the sum of all line totals for non-cancelled items. Label it "Subtotal" and show the amount using the currency symbol from the Zustand settings cache.

The left panel is read-only. No editing of items is possible from the billing screen. If the cashier needs to modify the order, they must go back, reopen the order in the Orders module, and make changes there before returning to billing.

### Right Panel — Billing Controls

The right panel uses the page background color. This is where the cashier configures the financial details of the bill. The panel is organized into clearly separated sections from top to bottom: Discount Section, Additional Charges Section, Tax Section, Payment Section, and Bill Summary Section at the very bottom.

---

## Discount Section

The Discount Section has a heading "Discount" in the yellow color. It has two separate flows side by side or stacked depending on available space: a Predefined Discount selector and a Coupon Code entry. Only one discount can be applied at a time — applying one clears the other.

### Predefined Discount Flow

Show a SelectInput dropdown labeled "Select Discount". Populate it by calling GET /api/discounts to fetch all active discounts. The dropdown shows each discount's name and its type and value, for example "Happy Hour — 10% off" or "Staff Discount — Flat Rs.50".

Filter the dropdown to only show discounts whose applies_to value matches the current order type. A discount with applies_to = DINE_IN should not appear for TAKEAWAY orders and vice versa. Discounts with applies_to = ALL appear for all order types.

When a discount is selected, check its min_order_amount against the current subtotal. If the subtotal is below the minimum, show a warning message in the yellow color below the dropdown: "Minimum order amount of Rs.[min] required for this discount. Current subtotal is Rs.[subtotal]." Disable the discount application until the minimum is met or the discount is deselected.

When a valid discount is selected, calculate and display the discount amount below the dropdown. For PERCENTAGE discounts, calculate percentage of the subtotal and apply the max_discount_cap if configured. Show the calculated amount in the green color: "- Rs.[amount]".

### Coupon Code Flow

Show a TextInput labeled "Coupon Code" with placeholder "Enter coupon code…" and an Apply button beside it.

When Apply is clicked, call POST /api/coupons/validate with the entered code and the current order subtotal. The validation response either returns the discount amount if the coupon is valid or an error code if not.

Handle the following error cases from the validation response:

If the coupon code does not exist, show: "Invalid coupon code."

If the coupon is inactive, show: "This coupon is no longer active."

If the coupon has expired (valid_until is in the past), show: "This coupon has expired."

If the coupon has not yet started (valid_from is in the future), show: "This coupon is not yet active."

If the coupon has reached its maximum uses, show: "This coupon has reached its usage limit."

If the order subtotal is below the coupon's min_order_amount, show: "Minimum order amount of Rs.[min] required for this coupon."

All error messages are shown in the red color below the coupon input. On a valid response, show the coupon discount amount in the green color and display the coupon code as an applied tag that can be removed by clicking an X beside it.

### Clearing Discounts

When a predefined discount is selected after a coupon was applied, clear the coupon. When a coupon is applied after a predefined discount was selected, clear the predefined discount selection. Show a brief inline message when one is cleared due to the other being applied: "Coupon cleared — predefined discount applied." or vice versa.

---

## Additional Charges Section

The Additional Charges Section has a heading "Additional Charges" in the yellow color. Fetch all active additional charges from GET /api/settings/additional-charges. Filter charges to only show those whose apply_to matches the current order type (ALL charges always appear, type-specific charges only appear for matching order types).

Show each applicable charge as a row with the charge name, its type and value description (for example "Service Charge — 10%" or "Packaging — Flat Rs.20"), and a toggle switch to include or exclude it from this bill. All applicable charges are included by default (toggle on).

Calculate the charge amount for each included charge. For PERCENTAGE charges, apply the percentage to the subtotal after discount. For FLAT charges, use the flat value directly. Show the calculated amount beside each charge row.

If no additional charges are configured or none apply to the current order type, show a muted text message: "No additional charges configured."

---

## Tax Section

The Tax Section has a heading "Tax" in the yellow color. This section is read-only — the cashier cannot change tax settings here. It is informational.

Show the configured tax mode (Exclusive or Inclusive) in muted text as a label.

Calculate and show the GST amount based on the tax_calc_mode_snapshot stored on the order. This snapshot was captured when the order was created and cannot change mid-order regardless of any settings changes made since.

The tax calculation logic must follow the snapshot exactly:

If tax_calc_mode_snapshot is ON_DISCOUNTED, calculate tax as follows: take the discounted subtotal (subtotal minus discount amount), then sum only the line totals of taxable items (is_taxable_snapshot = 1) in the same proportion as they represent of the total subtotal, and apply the GST rate to that taxable discounted amount.

If tax_calc_mode_snapshot is ON_SUBTOTAL, calculate tax on the taxable portion of the original subtotal before any discount is applied, then subtract the discount from the post-tax total.

For both modes, only apply GST to items where is_taxable_snapshot is 1. Items with is_taxable_snapshot = 0 are never taxed regardless of the mode.

The GST rate used must come from the outlet_config gst_rate at the time of bill generation, divided by 100 to get the percentage.

Show the calculated GST amount labeled "GST ([rate]%)" in white text.

Show a note in muted text: "Tax calculated based on order settings at time of creation."

---

## Payment Section

The Payment Section has a heading "Payment" in the yellow color.

Show a SelectInput for Payment Mode. Populate it by calling GET /api/settings/payment-modes to fetch all active payment modes. The dropdown shows each payment mode name. The cashier must select exactly one payment mode.

Show a two-option toggle for Payment Status: PAID and NOT PAID. The toggle uses the green color for PAID and the red color for NOT PAID. Default to PAID.

---

## Bill Summary Section

The Bill Summary Section appears at the bottom of the right panel. It is the final calculation display before the cashier generates the bill.

Show the following lines in order, only showing lines that have a non-zero value:

Subtotal — always shown. The sum of all non-cancelled line totals.

Discount — shown only if a discount or coupon is applied. Display as a negative value in the green color with the discount type and label, for example "Discount (Happy Hour) — Rs.50.00".

Additional Charges — shown only if any charges are toggled on. Show each charge on its own line or aggregate them into a single "Additional Charges" line.

GST — shown only if any taxable items exist. Show as "GST ([rate]%)" with the calculated amount.

Round Off — always shown. The ceiling rounding difference between the raw total and the final whole number total. Label it "Round Off" and show the value as a positive amount in muted text, for example "+ Rs.0.71". Show this even if the round-off is Rs.0.00 to make the calculation transparent.

TOTAL — always shown. The final payable amount after all calculations and ceiling rounding. Display in a larger font size using the white primary color and bold. The TOTAL must always be a whole number (no decimal places) due to ceiling rounding.

Show a brief calculation note below the totals in muted text: "All amounts in [currency symbol][currency code]."

### Generate Bill Button

Show a large Generate Bill button below the Bill Summary using the accent color. The button is disabled until a payment mode is selected. Show a disabled tooltip: "Please select a payment mode to generate the bill."

When Generate Bill is clicked, show a brief loading state on the button (spinner inside, disabled) while the API call is in progress. Do not allow double submission.

---

## Billing Calculation Logic

Implement the billing calculation as a pure function that takes the order items, discount, charges, and tax settings and returns all calculated values. This function must be used both for the live preview in the Bill Summary Section and for the final server-side calculation at bill generation time. The server must independently calculate and verify the amounts — never trust client-submitted totals.

The calculation steps in order:

Step 1 — Calculate subtotal. Sum all line totals for non-cancelled order items. Each line total is price_snapshot multiplied by quantity plus the sum of each modifier price_snapshot multiplied by its quantity, all multiplied by the item quantity. Store this as subtotal.

Step 2 — Calculate discount amount. If a predefined discount is applied, calculate the discount based on its type and value with the max_discount_cap applied for percentage discounts. If a coupon is applied, use the validated discount amount from the coupon validation response. If neither is applied, discount_amount is 0.

Step 3 — Calculate discounted subtotal. discounted_subtotal = subtotal minus discount_amount.

Step 4 — Calculate taxable base depending on tax_calc_mode_snapshot. If ON_DISCOUNTED, the taxable base is the sum of only the taxable item line totals multiplied by (discounted_subtotal divided by subtotal) to proportionally apply the discount to taxable items. If ON_SUBTOTAL, the taxable base is the sum of only the taxable item line totals from the original subtotal before discount.

Step 5 — Calculate tax. tax_amount = taxable_base multiplied by gst_rate divided by 10000 (since gst_rate is stored as integer multiplied by 100, for example 500 for 5 percent, so divide by 100 to get the rate and then apply).

Step 6 — Calculate additional charges amount. For each included PERCENTAGE charge, calculate charge_value divided by 10000 multiplied by discounted_subtotal (applying after discount). For each included FLAT charge, use the charge value divided by 100 directly. Sum all included charges into additional_charges_amount.

Step 7 — Calculate raw total. raw_total = discounted_subtotal plus tax_amount plus additional_charges_amount. Store this with full decimal precision.

Step 8 — Apply ceiling rounding. final_total = ceiling of raw_total. round_off_amount = final_total minus raw_total. Both raw_total and final_total are in paise (multiply by 100 for storage). The final_total stored in the receipts table must be a whole rupee amount in paise with no fractional paise.

All intermediate values (subtotal, tax_amount, discount_amount, additional_charges_amount, round_off_amount, total_amount) must be stored in the receipts table as integers in paise.

---

## Receipt Generation

When Generate Bill is clicked and the API call succeeds, the following must happen atomically in a single database transaction on the server. If any part of this transaction fails, every part must be rolled back.

### Transaction Steps

Step 1 — Generate the receipt number. Query the maximum receipt number sequence for today's date in the outlet configured timezone. Increment by 1. If no receipts exist for today, start at 1. Format as YYYY-MM-DD-XXXXX with zero-padded 5-digit sequence. This increment must be done inside the transaction with a lock to prevent duplicate numbers from concurrent requests.

Step 2 — Insert the receipt row. Insert into the receipts table with all calculated values: receipt_number, order_id, version = 1, status = LOCKED, payment_status, payment_mode_id, subtotal, tax_amount, discount_amount, discount_type, discount_value, coupon_code (if coupon was used), additional_charges_amount, round_off_amount, total_amount, billed_by from the JWT, billed_at as current timestamp, branch_id from outlet_config.

Step 3 — Update the order status to BILLED. Set the order status to BILLED in the orders table.

Step 4 — Release the table. For dine-in orders, update the restaurant_table to reflect it is now free. This is done implicitly — since the order status is now BILLED and the Orders module queries active orders by status, the table will show as available once the RECEIPT_GENERATED event is received and the frontend refreshes.

Step 5 — Increment coupon usage. If a coupon was applied, atomically increment the times_used counter on the coupons table for that coupon code. Use a SQL update with increment to prevent race conditions.

Step 6 — Update customer spend. If the order has a customer_id, update the customers table: increment visit_count by 1, add the total_amount to total_spend, and update last_visit to the current timestamp.

Step 7 — Create audit log entry. Insert an audit_log entry with action RECEIPT_GENERATED, entity_type as receipt, entity_id as the new receipt id, and the total amount in new_value.

Step 8 — Trigger stock deduction. After the receipt row is committed, trigger the stock deduction process. This process is described in detail below. If stock deduction fails for any reason, do NOT roll back the receipt — receipt generation must succeed regardless of stock deduction issues. Log any stock deduction failures separately and surface them as notifications.

If any step from 1 through 7 fails, roll back the entire transaction. Return an error to the frontend: "Bill generation failed. No charges have been applied. Please try again."

### Stock Deduction Trigger

After the receipt transaction commits successfully, trigger stock deduction as a separate non-blocking operation. It must not block the receipt generation response.

The stock deduction logic iterates over all non-cancelled order_items in this order. For each order_item, look up the recipe_ingredients for the variant_id. For each ingredient in the recipe, deduct quantity_in_recipe multiplied by the order_item quantity from the ingredient current_stock. For each order_item_modifier on the item, look up the modifier_ingredients and deduct those quantities multiplied by the modifier quantity and the order_item quantity.

For each deduction, insert a stock_ledger entry with entry_type = DEDUCTION, reference_type = ORDER, reference_id = the order_id, quantity_change as a negative number, stock_before and stock_after snapshots, and performed_by set to the billed_by user id.

After each deduction, check if the ingredient current_stock has fallen below its low_stock_threshold. If it has, emit a LOW_STOCK_ALERT Socket.io event using emitToAll and create a LOW_STOCK_ALERT notification for the notification bell as defined in Sprint 6. The LOW_STOCK_ALERT event payload must include the ingredient_id, ingredient_name, current_stock, and threshold.

If a variant has no recipe configured (has_recipe = 0), skip stock deduction for that variant silently.

If the stock deduction for any ingredient would result in negative stock, allow it. Do not block the deduction. Log a STOCK_INCONSISTENCY event to the notification bell for Admin.

All stock deductions for a single receipt must be wrapped in their own database transaction separate from the receipt transaction. If the stock deduction transaction fails, log the failure and emit a STOCK_INCONSISTENCY notification but do not affect the receipt.

---

## Post-Bill Generation UI

After the receipt is generated successfully, the billing screen shows a Billing Confirmation Modal. This modal is not the generic ConfirmationModal from Sprint 4 — it is a dedicated success modal.

The Billing Confirmation Modal has:

A large success icon in the green color at the top.

The receipt number displayed prominently: "INV-[receipt number]" in the accent color and large font.

The total amount displayed below in white bold text: "Total: Rs.[amount]".

The payment mode and status below that in muted text.

Two buttons side by side: a "Print Again" button and a "Close" button.

The Print Again button triggers the invoice print preview again (described below). It is disabled during an active print job and re-enables after print completes or fails.

The Close button dismisses the modal. After Close is clicked, navigate away from the billing screen back to the Orders module ALL sub-section. The table that was just billed now shows as available (green border) because the RECEIPT_GENERATED Socket.io event has been emitted and the Orders module has updated.

The Billing Confirmation Modal can only be shown once per bill generation. If it is dismissed it cannot be reopened. All future reprints go through the Receipts module.

### Auto-Print on Bill Generation

Immediately after the receipt is generated and before the Billing Confirmation Modal is shown, automatically trigger the invoice print preview. The print preview opens as a separate Electron BrowserWindow (a new window, not the main window). Only trigger auto-print for users with CAN_PRINT_INVOICE permission. If the user does not have this permission, skip auto-print and show the Billing Confirmation Modal directly without the Print Again button.

---

## Invoice Print Preview Window

The print preview window is an Electron BrowserWindow that renders the 80mm thermal invoice layout. It is opened via an IPC call from the renderer to the main process which creates a new BrowserWindow configured for the 80mm paper size.

The invoice HTML page rendered in this window must use a fixed width of 302 pixels (the pixel equivalent of 80mm at 96 DPI). Use a white background for the print area with black text to simulate the thermal receipt appearance. The page uses a monospace or thermal-print-appropriate font.

The invoice layout renders the following blocks in order:

Header Block (centered): Restaurant Name in the largest text, bold. Address on the next line. Phone Number. Email. GSTIN (only if configured). FSSAI License Number (only if configured).

A full-width dashed divider line.

Order Type Banner (centered, bold): asterisk asterisk asterisk DINE-IN asterisk asterisk asterisk or TAKEAWAY or DELIVERY depending on the order type.

A full-width dashed divider line.

Order Meta Block (left aligned): Invoice No on the left and Date and time on the right on the same line. On the next line, the order-type-specific field: for Dine-in show "Table: [table name]", for Takeaway and Delivery show "Customer: [customer name]". Then "Served By: [staff name]". Then "Order ID: [order id]". For QSR orders, show "Token: #[token number]".

A full-width dashed divider line.

Line Items Block: A header row with columns SN, Item, Qty, Price, Amt. Then one row per non-cancelled order item. The item column shows the item name with the variant name in parentheses. Below each item row, show modifier rows indented with a ">" prefix showing the modifier name, quantity, and price. Below each taxable item, show an indented "[GST [rate]%]" label.

A full-width dashed divider line.

Totals Block (right aligned values): Subtotal, then GST ([rate]%) only if tax exists, then Discount only if applied with the discount name and negative amount, then Additional Charges only if applied, then Round Off as "+Rs.[amount]", then TOTAL in the largest text bold.

A full-width dashed divider line.

Payment Block (left aligned): "Payment: [payment mode name]" and "Status: PAID" or "Status: NOT PAID".

A full-width dashed divider line.

Footer (centered): "Thank you for visiting!"

### Special Invoice State Labels

If the receipt has been voided (built in Sprint 13), show a large "VOID" label at the very top of the invoice immediately below the header block and above the order type banner. The rest of the invoice content prints normally for audit reference.

If the receipt is a revised version (reopened and re-billed, built in Sprint 13), show a large "REVISED" label at the top.

If the receipt is the original superseded version, show a large "ORIGINAL" label at the top.

For this sprint, no special labels are needed since all generated receipts are fresh LOCKED receipts.

### Print Button in Preview Window

The print preview window shows the formatted invoice and a toolbar at the top of the window (outside the 80mm print area) with two buttons: a "Print" button and a "Close" button. The toolbar uses the card background color.

The Print button calls the Electron window.print() API which opens the OS native print dialog. The user can select their thermal printer from the dialog and print. The Print button is disabled during an active print job and re-enables after.

The Close button closes the BrowserWindow.

---

## Socket.io Events After Bill Generation

After successful receipt generation, emit the following events using emitToAll:

RECEIPT_GENERATED with payload containing receipt_id, order_id, table_id, and total_amount. This event causes the Orders module on all devices to update the relevant table card to available.

STOCK_DEDUCTED events for each ingredient that was deducted. Each event contains ingredient_id, quantity_change, and new current_stock level.

LOW_STOCK_ALERT events for each ingredient that fell below its threshold after deduction.

---

## API Endpoints for This Sprint

GET /api/discounts — requires ACCESS_SETTINGS permission. Returns all active discounts. Accepts an optional order_type query parameter to filter by applies_to.

POST /api/coupons/validate — requires CAN_CREATE_ORDER permission. Accepts code and order_amount in the request body. Validates the coupon against all rules: active status, date range, usage count, minimum order amount. Returns the discount amount in paise if valid or a specific error code and message if not. Does not increment times_used — that happens only at bill generation.

POST /api/orders/:id/bill — requires CAN_MARK_ORDER_COMPLETED permission. Accepts payment_status, payment_mode_id, discount_id (optional), coupon_code (optional), and applied_charges as an array of additional_charge_ids that were toggled on. The server independently recalculates all amounts — never trusts client-submitted totals. Performs the full transaction described above. Triggers stock deduction asynchronously after transaction commit. Emits RECEIPT_GENERATED and stock events. Returns the created receipt object with the receipt_number.

GET /api/settings/additional-charges — this endpoint was built in Sprint 5. No changes needed. Ensure it is callable from the billing screen frontend.

---

## What the App Should Look Like After This Sprint

When a cashier opens the billing screen for a COMPLETED order, they see the full order summary on the left with all items, quantities, and a subtotal.

On the right panel, they can select a predefined discount from the dropdown — the calculated discount amount appears in green. Or they can enter a coupon code and click Apply — the coupon is validated in real time and either shows the discount amount or a specific error message.

Any configured additional charges appear as toggleable rows. The tax section shows the GST calculation based on the order snapshot.

After selecting a payment mode and toggling PAID or NOT PAID, the Generate Bill button becomes active. The Bill Summary shows the complete breakdown: subtotal, discount, additional charges, GST, round off, and the final TOTAL as a whole number.

Clicking Generate Bill triggers the loading state on the button. The invoice print preview window opens automatically. The Billing Confirmation Modal appears with the receipt number and total. Clicking Print Again reopens the print preview. Clicking Close navigates back to the Orders grid where the billed table now shows as available.

On the Kitchen display and all other connected devices, the table card updates to green via the RECEIPT_GENERATED Socket.io event.

In the notification bell, if any ingredient fell below its low stock threshold during the stock deduction, a LOW_STOCK_ALERT notification appears.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The server must independently recalculate all billing amounts from the database. Never trust or use client-submitted totals. The client sends only the configuration choices (which discount, which coupon, which payment mode, which charges are included) and the server calculates everything from scratch using the order_items snapshots.

The receipt generation transaction (steps 1 through 7) must be fully atomic. Use a single SQLite transaction. If any step fails, roll back everything. The stock deduction runs outside this transaction so that a stock failure never blocks receipt creation.

The receipt_number daily sequence increment must be done inside the transaction with proper SQLite locking to prevent duplicate receipt numbers from two simultaneous bill generations.

Ceiling rounding must always round up, never down. A total of Rs.740.29 becomes Rs.741. A total of Rs.740.00 stays Rs.740 (no round-off needed, show Round Off as Rs.0.00 or omit it).

The invoice print preview must render the exact 80mm layout. Do not use a generic HTML page styled to look like an invoice. Build it as a dedicated narrow-width HTML document that accurately represents what will be printed on a thermal printer.

The stock deduction trigger must be non-blocking. The POST /api/orders/:id/bill API response must return before stock deduction completes. Use a setImmediate or process.nextTick pattern to defer the stock deduction after the response is sent.

Do not build the Receipts module list page, receipt reopen flow, or void flow in this sprint. Those are built in Sprint 13.
