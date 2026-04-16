# Sprint 13 — Receipts Module: List, Detail, Versioning & Void
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 13. Sprints 1 through 12 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, complete Orders module, and the complete billing flow with receipt generation, stock deduction trigger, and invoice print preview are all working.

In this sprint your job is to build the complete Receipts module. This includes the receipts list page with search and filtering, the receipt detail view, the receipt reopen flow with detached edit mode and versioning, the void receipt flow, and all role-based access controls. The Receipts module is the post-billing transaction layer — it is read-heavy and action-light, designed for audit safety and financial integrity above all else.

After this sprint, cashiers and admins can view all historical receipts, search and filter them, reprint invoices, reopen receipts for corrections, and void receipts when necessary. Every action is fully audited and immutable once locked.

Read this entire prompt carefully before writing anything. Receipt immutability, versioning, and the reopen flow have strict rules that must be implemented exactly as specified. Financial integrity is non-negotiable.

---

## Receipts Module Access Control

The Receipts page is accessible to users with the ACCESS_RECEIPTS permission. Based on the default permission matrix this includes Admin and Cashier. Waiters do not have ACCESS_RECEIPTS by default. Use the ProtectedRoute component from Sprint 3 to enforce this. Users without ACCESS_RECEIPTS see the Access Denied screen.

However, Waiters can see their own receipts in a filtered view if their role has been granted ACCESS_RECEIPTS by the Admin. Even in this case, the Waiter sees only receipts for orders they personally created. This filtering is enforced server-side based on the JWT user id, not just on the frontend.

---

## Receipts Page Layout

The Receipts page is a full content area page with no left sub-navigation panel. It has a top control bar and a main content area below it.

### Top Control Bar

The top control bar is a horizontal bar using the card background color below the main top bar. It contains the following elements from left to right:

A search input with placeholder "Search by receipt ID, customer name, table, or order ID". The search is debounced at 300ms. No full page reload on each keystroke. The search input has a small search icon on the left inside the field.

A Filters button with a badge showing the number of active non-default filters, for example "Filters (2)". Clicking it opens the filter panel described below.

A Date Range selector on the right side of the control bar. Show preset buttons: Today, Last 7 Days, This Month, Last Month. The active preset is highlighted with the accent color. A Custom button opens two date pickers for from and to dates. For standard roles the maximum custom range is 31 days. For Admin the maximum is 365 days. The default date range is Today.

An Export button on the far right. This button is visible but disabled in v1 with a tooltip: "Export coming in a future version." Style it in the muted color with a disabled cursor.

### Filter Panel

The filter panel appears below the top control bar when the Filters button is clicked. It is an inline expanding panel, not a modal, that pushes the receipt list down when open. It has a close button on the right to collapse it.

The filter panel contains the following filter groups displayed horizontally:

Order Type filter with options: All (default), Dine-in, Takeaway, Delivery. Single select.

Payment Status filter with options: All (default), Paid, Not Paid. Single select.

Receipt Status filter with options: All (default), Locked, Reopened, Void. Void receipts are hidden by default — the Void option must be explicitly selected to show them.

A Clear All Filters button that resets all filters to their defaults.

Filters apply immediately when changed — no Apply button needed. The receipt list updates as the cashier changes filter values.

---

## Receipt List — Main Table

The main content area shows the receipts as a table with the following columns:

Receipt ID — the receipt_number formatted as a clickable link that opens the receipt detail view. Show it in the accent color as a link style.

Date and Time — the billed_at timestamp formatted as DD/MM/YYYY HH:MM:SS in the outlet configured timezone. Show in muted text.

Order Type — shown as a badge. Dine-in in green, Takeaway in blue, Delivery in yellow.

Table or Reference — for dine-in show the table name. For takeaway and delivery show the customer name or order reference. For QSR orders show the token number prefixed with "Token #". For orders with no reference show "N/A" in muted text.

Customer Name — if available. Show "—" in muted text if no customer is associated.

Total Amount — the total_amount from the receipt displayed in the outlet currency. Show in white primary text.

Payment Status — PAID shown as a green badge, NOT PAID shown as a red badge.

Payment Mode — the payment mode name in muted text.

Receipt Status — LOCKED shown as a neutral grey badge, REOPENED shown as an amber badge, VOID shown as a red badge with the label "VOID".

Actions — a set of icon buttons on the right. Show a Print button (printer icon) for all non-void receipts for users with CAN_PRINT_INVOICE permission. Show a Reopen button (pencil icon) for LOCKED receipts for users with CAN_REOPEN_BILLED_ORDER permission. Show no action buttons for VOID receipts — they are audit-only.

The table must support server-side pagination. Show 25 rows per page with Previous, Next, and page number indicator. For large datasets use the indexed queries on created_at and branch_id defined in Sprint 2.

Search is debounced at 300ms and triggers a new server-side query. The list updates without a full page reload.

Show a loading skeleton while data is being fetched. Show the empty state when no receipts match: a centered receipt icon in muted color with the message "No receipts found for the selected filters." and a Clear Filters button if any non-default filters are active.

---

## Receipt Detail View

Clicking any receipt row in the list opens the receipt detail view. The detail view slides in as a right panel or replaces the list view with a back button to return to the list. Both approaches are acceptable — choose the one that fits the layout better.

### Detail View Contents

The detail view has the following sections:

A header section showing the receipt number in the accent color and large font, the receipt status badge, the billed_at timestamp, and the version number if greater than 1 shown as "v[N]" in muted text.

An order information section showing: Order ID (clickable link that navigates to the HISTORY tab of the Orders module for that order), Order Type badge, Table or Reference, Customer Name if available, Delivery Person if applicable, QSR Token Number if applicable, and the Served By staff name.

A line items section showing all order items in the receipt. Group by KOT batch with small batch headers. For each item show the serial number, item name with variant in parentheses, quantity, unit price, and line total. Show modifier rows indented below each item. Show cancelled items with a strikethrough and red CANCELLED label — they are visible in the audit view but excluded from totals. Show the GST indicator label beside taxable items.

A totals section showing all the financial lines in order: Subtotal, Discount (if applied, showing the discount name or coupon code), Additional Charges (if any), GST (if any taxable items), Round Off, and the TOTAL in bold large text. Show the payment mode and payment status below the totals.

An audit trail section showing: Created By and created_at, Billed By and billed_at, Reopened By and reopened_at (if applicable), Voided By and voided_at and void_reason (if voided).

A version history section showing all versions of this receipt as a list. Each version shows its version number, the locked_at timestamp, and the locked_by staff name. The current version is highlighted. Clicking any previous version shows its snapshot in a side panel or replaces the detail view content temporarily with a "Viewing Version [N] — This is a superseded version" banner at the top. A Back to Current Version button returns to the latest version.

The version history section is only visible to Admin (full access) and Cashier (view-only access without the ability to view individual version snapshots).

### Action Buttons in Detail View

At the top right of the detail view, show a row of action buttons:

A Print button for users with CAN_PRINT_INVOICE permission. Clicking it opens the invoice print preview window using the same Electron BrowserWindow mechanism built in Sprint 12. For VOID receipts, the printed invoice shows the VOID label. For superseded versions, the printed invoice shows the ORIGINAL label.

A Reopen button for LOCKED receipts for users with CAN_REOPEN_BILLED_ORDER permission. Clicking it triggers the reopen flow described below.

A Void button for LOCKED or REOPENED receipts for users with CAN_VOID_RECEIPT permission. Clicking it triggers the void flow described below.

No action buttons are shown for VOID receipts. They are purely for viewing and printing for audit purposes.

---

## Reopen Receipt Flow

Reopening a receipt is a high-risk financial correction action. It is restricted by the CAN_REOPEN_BILLED_ORDER permission. Every reopen action is fully logged in the audit trail.

### Reopen Initiation

When the Reopen button is clicked, show the ConfirmationModal with title "Reopen Receipt", description "This will unlock the receipt for editing. A new version will be created when you save the updated bill. The original receipt will be preserved for audit purposes.", the standard Confirm button, and an optional TextInput field inside the modal for a reopen reason. The reason field is optional but recommended.

If the receipt being reopened has a billed_at timestamp older than 180 days from today, show an additional warning message inside the confirmation modal in the yellow color: "Warning: You are reopening a receipt older than 180 days. This may affect historical reports. The operation will proceed if you confirm."

### On Reopen Confirmation

Call POST /api/receipts/:id/reopen with the optional reason in the request body.

The server must perform the following in a single transaction:

Create a snapshot of the current receipt state and save it to the receipt_versions table. The snapshot_json must be a complete JSON serialization of the current receipt including all order items, all modifiers, all totals, the payment details, and all audit fields. Set version_number to the current version value. Set locked_by to the user id. Set locked_at to the current timestamp.

Update the receipt status to REOPENED. Set reopened_by to the current user id. Set reopened_at to the current timestamp.

Create an audit log entry with action RECEIPT_REOPENED.

Emit a RECEIPT_VOIDED Socket.io event — actually emit a new event type RECEIPT_REOPENED to all clients so other devices know this receipt is being edited. Use emitToAll from Sprint 6.

Return the updated receipt.

On the frontend after successful reopen, navigate to the Detached Edit Mode workspace described below.

### Detached Edit Mode Workspace

The Detached Edit Mode workspace is a specialized editing interface. It is not the same as the normal billing screen. It is accessed only through the receipt reopen flow.

Show a prominent warning banner at the very top of the workspace using the yellow color background and dark text: "Editing Reopened Receipt — Detached Mode. Table: Not Assigned. Changes are not live until you save the updated bill."

The workspace has the same two-panel layout as the billing screen from Sprint 12: the left panel shows the current order items from the reopened order, and the right panel shows the billing controls.

The key differences from the normal billing screen are:

The order is shown with its original items. The cashier can adjust discounts, coupons, payment mode, and payment status. They can also modify quantities and add or remove items from the order if the order has not been fully completed — however modifying line items in a reopened receipt is complex and for v1, limit the editing to: changing the discount or coupon, changing the payment mode, changing the payment status, and changing additional charges toggles. Line item modification in reopened receipts is deferred to a future version.

Show an informational note at the top of the right panel in muted text: "Previously collected: Rs.[original_total_amount]." This is informational only and does not affect calculations.

A 30 minute inactivity timer runs in the background. Inactivity is defined as no changes made to any billing field in the workspace. At 25 minutes, show a warning toast: "Your editing session expires in 5 minutes. Click anywhere to continue." Clicking anywhere in the workspace resets the timer to the full 30 minutes. If the timer reaches 30 minutes without activity, automatically discard all changes, revert the receipt to LOCKED status on the server (call a server endpoint to revert), and navigate the user back to the receipt detail view with a toast: "Editing session expired. No changes were saved."

A Save Updated Bill button at the bottom of the right panel. When clicked, perform the same billing calculation and receipt generation flow as Sprint 12 but instead of creating a new receipt, update the existing receipt. The save flow is described below.

A Cancel Editing button beside Save. Clicking it shows the ConfirmationModal with title "Cancel Editing", description "All unsaved changes will be discarded. The receipt will remain in its current state.", and the destructive Confirm button. On confirm, revert the receipt to LOCKED status on the server and navigate back to the receipt detail view.

### Saving a Reopened Receipt

When Save Updated Bill is clicked in the detached edit workspace:

Call POST /api/receipts/:id/save-reopened with the updated billing configuration (updated discount, payment mode, payment status, charges selection).

On the server, perform the following in a single transaction:

Recalculate all amounts server-side from the order items and the submitted configuration.

Increment the version number on the receipt by 1.

Update all financial fields on the receipt with the recalculated values.

Update the payment_status, payment_mode_id, discount fields, and coupon_code.

Update the receipt status back to LOCKED.

Create another receipt_version snapshot for this new locked version with the updated values.

Create an audit log entry with action RECEIPT_UPDATED.

Emit a RECEIPT_UPDATED event to all clients.

Trigger stock reversal and reapplication described below.

Return the updated receipt.

On the frontend after successful save, open the invoice print preview for the new version of the receipt automatically. The print preview shows the REVISED label at the top. Then show the Billing Confirmation Modal adapted for reopen: title "Receipt Updated Successfully" instead of "Bill Generated Successfully", and the same Print Again and Close buttons.

### Stock Reversal and Reapplication on Reopen Save

When a reopened receipt is saved, the stock system must correct itself:

Step 1 — Reversal: Look up all stock_ledger entries with reference_type = ORDER and reference_id = this order_id that were created during the original billing. For each deduction entry, create a new stock_ledger entry with entry_type = ADJUSTMENT and a positive quantity_change equal to the absolute value of the original deduction (reversing it). Update the ingredient current_stock accordingly.

Step 2 — Reapplication: Run the stock deduction logic again from scratch based on the current order items (which may have changed if line items were modified). Insert new DEDUCTION stock_ledger entries and update ingredient current_stock accordingly.

If the reversal causes any ingredient stock to go negative (because other orders used those ingredients after the original deduction), allow it. Log a STOCK_INCONSISTENCY event and emit a notification to Admin as described in Sprint 6.

Step 3 — Notification: After the reversal and reapplication, check all affected ingredients for low stock threshold breaches and emit LOW_STOCK_ALERT notifications as needed.

---

## Void Receipt Flow

Voiding a receipt is the most destructive allowed action on a receipt. It permanently marks the receipt as void and removes it from revenue calculations. Only Admin with CAN_VOID_RECEIPT permission can void receipts.

### Void Initiation

When the Void button is clicked, show the ConfirmationModal with title "Void Receipt", description "This receipt will be permanently voided. It cannot be edited, reopened, or used operationally after voiding. It will remain in the system for audit purposes only and will be excluded from revenue reports.", a required TextInput inside the modal for the void reason (the reason is mandatory for voids — show a validation error if empty), and the destructive Confirm button.

### On Void Confirmation

Call POST /api/receipts/:id/void with the required reason.

The server must perform the following in a single transaction:

Update the receipt status to VOID. Set voided_by to the current user id. Set voided_at to the current timestamp. Set void_reason to the submitted reason.

The order remains in BILLED status — voiding a receipt does not revert the order status. The order data is preserved.

Create an audit log entry with action RECEIPT_VOIDED including the void_reason in new_value.

Emit a RECEIPT_VOIDED Socket.io event to all clients using emitToAll.

Return the updated receipt.

Stock reversal on void is NOT automatic in v1. Show an informational message after the void is confirmed: "Receipt voided. Note: Stock deductions from this receipt have not been automatically reversed. Please make manual stock adjustments in the Stock module if needed." Show this as a persistent info toast that stays visible until the user dismisses it.

On the frontend after successful void, update the receipt in the list to show the red VOID badge. Remove all action buttons except the Print button. Navigate back to the receipts list.

---

## API Endpoints for This Sprint

GET /api/receipts — requires ACCESS_RECEIPTS permission. Accepts query parameters: search (string), order_type, payment_status, status (receipt status), date_from, date_to, page (default 1), limit (default 25). Applies role-based filtering: Waiter sees only their own orders' receipts if granted ACCESS_RECEIPTS. Returns paginated results with total_count and total_pages. Uses the idx_receipts_created and idx_receipts_number indexes for performance.

GET /api/receipts/:id — requires ACCESS_RECEIPTS permission. Returns the full receipt detail including order items with modifiers, all financial fields, audit fields, associated order details (table, customer, delivery info, token number), and the version history list (version_number, locked_at, locked_by name). For non-Admin roles, omit the snapshot_json from version history entries — just show the metadata.

GET /api/receipts/:id/versions — requires ACCESS_RECEIPTS permission. Returns all receipt_versions for this receipt. For Admin, include the full snapshot_json. For Cashier, include metadata only (version_number, locked_at, locked_by name). For Waiter, return 403 Forbidden.

GET /api/receipts/:id/print-data — requires CAN_PRINT_INVOICE permission. Returns all data needed to render the invoice print preview: receipt details, order items, outlet config snapshot fields (shop_name, address, phone, email, gstin, fssai_number), and the special state label if applicable (VOID, REVISED, ORIGINAL).

POST /api/receipts/:id/reopen — requires CAN_REOPEN_BILLED_ORDER permission. Validates receipt is in LOCKED status. Performs the reopen transaction described above. Returns the updated receipt with REOPENED status.

POST /api/receipts/:id/save-reopened — requires CAN_REOPEN_BILLED_ORDER permission. Validates receipt is in REOPENED status. Accepts updated billing configuration. Performs the save transaction described above including stock reversal and reapplication. Returns the updated receipt with LOCKED status and the new version number.

POST /api/receipts/:id/revert-reopen — requires CAN_REOPEN_BILLED_ORDER permission. Called when the inactivity timer expires or the user clicks Cancel Editing. Sets receipt status back to LOCKED. Sets reopened_by and reopened_at back to null. Creates an audit log entry RECEIPT_REOPEN_CANCELLED. Returns the reverted receipt.

POST /api/receipts/:id/void — requires CAN_VOID_RECEIPT permission. Validates receipt is in LOCKED or REOPENED status. Void is not allowed on already-VOID receipts. Performs the void transaction described above. Returns the voided receipt.

---

## Role-Based Access Summary for This Sprint

Admin can view all receipts for all dates up to 365 days, reopen receipts of any age, void receipts, view full version history with snapshots, and print all invoice types including void and superseded versions.

Cashier can view all receipts up to 31 days, print current version invoices, view version history metadata only, and reopen receipts only if explicitly granted CAN_REOPEN_BILLED_ORDER by Admin.

Waiter can view only their own receipts up to 31 days if granted ACCESS_RECEIPTS, but has no print access, no reopen access, and no version history access.

---

## Receipts Module Integration with Other Modules

The Receipts module must correctly integrate with navigation from other modules:

From the Orders module HISTORY tab, clicking "View Receipt" navigates to the Receipts module and opens the specific receipt detail view for that receipt_id. Implement this by reading the receipt_id URL parameter when the Receipts module mounts and automatically opening the detail view for that receipt.

From the billing confirmation modal in Sprint 12, the receipt_number shown is the newly generated receipt. If the user navigates to the Receipts module after billing, the new receipt should appear at the top of the list (it is the most recent billed_at entry for today).

---

## What the App Should Look Like After This Sprint

When the Admin or Cashier navigates to the Receipts page, they see the top control bar with search, filters, date range presets, and disabled export button. The receipt list shows today's receipts by default with all columns including status badges.

Searching by a receipt number, customer name, or table number filters the list in real time. Applying filters for order type, payment status, or receipt status narrows the results.

Clicking a receipt opens the detail view with the full order summary, financial breakdown, audit trail, and action buttons. Clicking Print opens the invoice print preview window. The printed invoice shows the correct content for the receipt status.

For LOCKED receipts, clicking Reopen shows the confirmation modal with the optional reason field. On confirm, the detached edit workspace opens. The cashier can change the discount, payment mode, or payment status. The 30 minute inactivity timer runs in the background. Saving creates a new version and opens the print preview showing the REVISED label. The original version is preserved and accessible in version history.

For Admin, clicking Void shows the confirmation modal with the mandatory reason field. On confirm, the receipt shows the red VOID badge and all editing actions disappear. The informational note about manual stock adjustment is shown.

Version history in the detail view shows all versions. Clicking a previous version temporarily shows its snapshot with the ORIGINAL label banner. The Back to Current Version button returns to the latest version.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

Receipt immutability is absolute. The original receipt row must never be directly modified except to update its status field (LOCKED to REOPENED to LOCKED, or LOCKED to VOID). All financial content changes go through the versioning system with a full snapshot before any change.

The void action is irreversible. Once a receipt is VOID, no endpoint should allow changing its status to anything else. Enforce this with a server-side check on every receipt update endpoint.

The inactivity timer in detached edit mode must be based on actual field changes, not mouse movement or page focus. Only changes to billing configuration fields (discount selection, coupon code, payment mode, payment status, charges toggles) should reset the timer.

The stock reversal and reapplication on reopen save must always run as a best-effort operation. A failure in stock reversal must never block the receipt save. Log the failure and emit the STOCK_INCONSISTENCY notification but return a successful receipt save response.

The role-based date range limit (31 days for Cashier, 365 days for Admin) must be enforced on the server side. If a client submits a date range exceeding the allowed limit for their role, the server must clamp the range to the maximum allowed, not return an error.

All server-side receipt queries must use the indexed columns defined in Sprint 2. Do not allow unindexed full table scans on the receipts table.

Do not build the Analytics module, Stock module UI, or Customer module in this sprint. Those are built in Sprints 14, 17, and 15 respectively.
