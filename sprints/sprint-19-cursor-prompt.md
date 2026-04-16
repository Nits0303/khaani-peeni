# Sprint 19 — Additional Charges, Custom Fields, Payment Modes, Notices & Dashboard Full Wiring
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 19. Sprints 1 through 18 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, complete Orders module, complete billing flow, complete Receipts module, complete Stock module, complete Customers module, complete Discounts and Coupons management, complete Analytics module, and complete Local Sync Server architecture are all working.

In this sprint your job is to complete four areas that were partially built in earlier sprints and need full implementation: the Notices system, the Additional Charges and Custom Fields management interfaces inside Restaurant Settings, the Payment Modes management completion, and most importantly the full wiring of the Dashboard module so it shows real live data from the database instead of placeholders. After this sprint the Dashboard is fully operational and the Restaurant Settings page is completely finished.

Read this entire prompt carefully before writing anything. The Dashboard is the first screen every user sees after login — it must be fast, real-time, and visually compelling.

---

## Part 1 — Notices System Completion

The notices system was defined in the database schema in Sprint 2 and the API endpoints were scaffolded in Sprint 6 as stubs. The Dashboard's Notice Board was left as a placeholder. This part completes the full notices system end to end.

### Notices API Completion

The /api/notices endpoints were stubbed in Sprint 6. Complete their full implementation now.

GET /api/notices — requires authentication from any logged-in user. Fetches notices visible to the current user's role. Filter by: notices where the visible_to_roles JSON array contains the current user's role_id, and notices where expires_at is null or expires_at is in the future. Order by is_pinned descending first (pinned notices at top) then by created_at descending. Return all matching notices.

POST /api/notices — requires Admin role (CAN_CONFIGURE_SETTINGS permission) by default. Creates a new notice. Accepts: title (required), body (required), priority (LOW, NORMAL, HIGH, URGENT — default NORMAL), visible_to_roles (array of role IDs — required), is_pinned (boolean — default false), expires_at (optional ISO datetime). Validates that visible_to_roles contains at least one valid role ID. Creates audit log entry NOTICE_CREATED. Emits a NOTICES_UPDATED Socket.io event to all connected clients using emitToAll so all devices refresh their notice board. Returns the created notice.

PUT /api/notices/:id — requires CAN_CONFIGURE_SETTINGS permission. Accepts any subset of notice fields for partial update. Validates visible_to_roles if provided. Creates audit log entry NOTICE_UPDATED. Emits NOTICES_UPDATED Socket.io event. Returns the updated notice.

DELETE /api/notices/:id — requires CAN_CONFIGURE_SETTINGS permission. Hard deletes the notice row. Creates audit log entry NOTICE_DELETED. Emits NOTICES_UPDATED Socket.io event. Returns success.

### Notice Board on Dashboard

The Notice Board section on the Dashboard (built as a placeholder in the Dashboard sprint) must now show real notices fetched from GET /api/notices. Wire the Notice Board to the real API.

On the frontend, set up a Socket.io listener for the NOTICES_UPDATED event. When this event is received, re-fetch GET /api/notices and refresh the notice board immediately without requiring a page reload.

Each notice is displayed as a card on the Notice Board. The card uses the card background color. Show the notice title in white bold text. Show the priority as a small badge: LOW in muted, NORMAL in blue, HIGH in yellow, URGENT in red. Show is_pinned notices with a pin icon in the accent color. Show the notice body in muted text below the title. Show the created_at timestamp as a relative label in muted text at the bottom of the card, for example "Posted 2 hours ago."

Pinned notices always appear first in the notice board regardless of creation time. Non-pinned notices appear below in reverse chronological order.

If no notices are visible to the current user's role, show: "No announcements at this time." in muted text centered in the notice board area.

### Notices Management UI in Settings

Add a Notices section to the Restaurant Settings page. Place it as a new sub-section item in the left settings navigation panel, positioned after Audit and Activity Logs, labeled "Notices." This sub-section is accessible only to users with CAN_CONFIGURE_SETTINGS permission.

The Notices sub-section shows a list of all notices (active and expired) with the following columns: title, priority badge, visible to roles (listed as role name tags), pinned status (pin icon if pinned), expires at (formatted date or "Never" in muted text if no expiry), and action buttons (Edit and Delete).

An Add Notice button in the top right using the accent color. Clicking it opens the Add Notice modal.

The Add Notice modal contains:

Title — TextInput, required.

Body — a multi-line TextArea, required. Allow at least 5 lines of visible text. Placeholder: "Write your announcement here…"

Priority — SelectInput with options LOW, NORMAL, HIGH, URGENT. Default to NORMAL. Show each option with a color indicator matching the badge colors.

Visible To Roles — a multi-select component showing all available roles. The admin must select at least one role. Show each role as a checkable tag. Provide a Select All button and a Deselect All button above the role checkboxes.

Pin to Top — a ToggleSwitch. Pinned notices always appear at the top of the notice board.

Expires At — an optional date-time picker. Helper text: "Leave blank for a notice that never expires." Show a note: "Expired notices are automatically hidden from the notice board."

A Create button using the accent color. On submit, call POST /api/notices. On success, close the modal, add the notice to the list, and show a success toast: "Notice posted. It is now visible on the Dashboard for the selected roles."

The Edit Notice modal follows the same structure as Add, pre-filled with current values. Call PUT /api/notices/:id on save.

The Delete Notice action uses the ConfirmationModal with the destructive Confirm button. On confirm, call DELETE /api/notices/:id. Remove the notice from the list and show a success toast: "Notice deleted."

---

## Part 2 — Additional Charges Management Completion

In Sprint 5, the Additional Charges section was built inside Billing Preferences. However, the management interface was only partially complete — the list display and toggle worked but the Add, Edit, and Delete modals may have been stubs or incomplete. This part ensures the Additional Charges management is fully functional.

Verify and complete the following:

The Add Charge modal is fully functional with all fields: Charge Name (TextInput, required), Charge Type (PERCENTAGE or FLAT — radio or toggle), Value (NumberInput with appropriate suffix/prefix), Applies To (SelectInput with ALL, DINE_IN, TAKEAWAY, DELIVERY), and Active toggle. The modal validates that value is greater than zero and for PERCENTAGE type that the value is 100 or less. On submit, calls POST /api/settings/additional-charges. On success, adds the charge to the list and shows a success toast.

The Edit Charge modal is fully functional with all fields pre-filled. Calls PUT /api/settings/additional-charges/:id on save.

The Delete Charge action uses the ConfirmationModal. Calls DELETE /api/settings/additional-charges/:id on confirm.

The active toggle on each charge row immediately saves the is_active change without opening a modal. Uses the same immediate save pattern as payment modes.

Additionally, verify that the billing screen in Sprint 12 correctly fetches and applies additional charges. The billing screen calls GET /api/settings/additional-charges and shows all charges with apply_to matching the current order type or ALL. Ensure that charges with apply_to = DINE_IN do not appear when billing a Takeaway order, and so on. If this filtering was not working correctly from Sprint 12, fix it now.

---

## Part 3 — Custom Fields Management Completion

Custom Fields were defined in the database schema in Sprint 2 and the API endpoints were defined in the TRD but may not have been built. Custom Fields allow the Admin to add extra data collection fields to orders or customer profiles — for example a "Delivery Notes" field on delivery orders or a "Birthday" field on customer profiles.

### Custom Fields Management UI

Add a Custom Fields sub-section to the Restaurant Settings page. Place it in the left navigation after Notices, labeled "Custom Fields." Accessible to users with CAN_CONFIGURE_SETTINGS permission.

The Custom Fields sub-section shows a list of all custom fields with: the field name, the field type badge (TEXT in blue, NUMBER in green, DATE in yellow, BOOLEAN in muted), the applies_to badge (ORDER in accent color, CUSTOMER in blue), the required status (a Required badge in red if is_required = 1), the active toggle, and Edit and Delete buttons.

An Add Custom Field button in the top right.

The Add Custom Field modal contains:

Field Name — TextInput, required. This becomes the label shown in the order creation or customer creation form. Placeholder: "e.g. Delivery Instructions, Allergy Notes, Birthday."

Field Type — SelectInput with options: Text (stores free text), Number (stores numeric value), Date (stores a date), Boolean (stores yes/no toggle). Default to Text.

Applies To — SelectInput with options: Order (field appears in order creation forms) and Customer (field appears in customer creation and edit forms). Default to Order.

Required — ToggleSwitch. If on, the field must be filled before the order or customer can be saved. Default to off.

A Create button. On submit, call POST /api/settings/custom-fields. On success, add to the list and show a success toast: "Custom field created."

The Edit modal pre-fills all fields. Calls PUT /api/settings/custom-fields/:id (add this endpoint if not built). On success, update the list entry.

The Delete action uses the ConfirmationModal. Calls DELETE /api/settings/custom-fields/:id (add this endpoint if not built). On confirm, remove from the list.

### Rendering Custom Fields in Order Creation and Customer Creation

When custom fields exist, they must appear in the relevant creation forms.

For ORDER custom fields: in the New Takeaway, New Delivery, and New Order creation modals from Sprint 9, after the existing fields, dynamically render any active ORDER custom fields. Each field renders as the appropriate input type based on its field_type: TextInput for TEXT, NumberInput for NUMBER, a date picker for DATE, and a ToggleSwitch for BOOLEAN. Show the field name as the label. Show a red asterisk beside required fields.

On order creation (POST /api/orders), include any custom field values in the request body as a custom_fields object. The server stores this as a JSON blob in a custom_field_values column on the orders table. Add this column via a new Drizzle migration if not already present.

For CUSTOMER custom fields: in the Add Customer and Edit Customer modals from Sprint 15, after the existing fields, dynamically render any active CUSTOMER custom fields in the same way.

On customer creation and update, include custom field values in the request body. Store in a custom_field_values JSON column on the customers table. Add this column via migration if not already present.

Custom field values are shown in the order detail view (HISTORY tab), in the customer detail view, and in the receipt detail view wherever order details are shown.

### API Endpoints for Custom Fields

GET /api/settings/custom-fields — requires ACCESS_SETTINGS permission. Returns all active custom fields. Accepts optional applies_to query parameter to filter by ORDER or CUSTOMER.

POST /api/settings/custom-fields — requires CAN_CONFIGURE_SETTINGS permission. Accepts field_name, field_type, applies_to, is_required (default 0), is_active (default 1). Creates audit log entry. Returns the created custom field.

PUT /api/settings/custom-fields/:id — requires CAN_CONFIGURE_SETTINGS permission. Accepts any subset of fields for partial update. Creates audit log entry. Returns the updated field.

DELETE /api/settings/custom-fields/:id — requires CAN_CONFIGURE_SETTINGS permission. Hard delete. Creates audit log entry. Returns success.

---

## Part 4 — Payment Modes Management Verification

Payment Modes were built in Sprint 5. Verify that the following are fully working correctly and fix any issues found:

The payment modes list shows correctly in the Billing Preferences sub-section of Restaurant Settings with name, is_active toggle, and Edit and Delete buttons.

The sort_order drag-to-reorder works. When a payment mode is dragged to a new position, call a bulk update endpoint to save the new sort_order values. If drag-and-drop was not implemented in Sprint 5, implement it now using a simple approach: add Up and Down arrow buttons beside each payment mode row in the list, same as the category reorder pattern in Sprint 7. Each click immediately saves the updated sort_order values.

The active toggle immediately saves with no confirmation modal needed.

The Edit modal works correctly and calls PUT /api/settings/payment-modes/:id.

The Delete action correctly checks whether the payment mode is referenced in any receipts before deleting, as described in Sprint 5. If referenced, return a 409 error and the frontend shows: "This payment mode cannot be deleted because it has been used in existing receipts. You can disable it instead." with a Disable button that sets is_active to 0.

The payment modes appear correctly in the payment mode dropdown in the billing screen (Sprint 12) in the correct sort_order.

---

## Part 5 — Dashboard Full Wiring

The Dashboard was built as a set of placeholder sections in Sprint 3. Every section showed static or empty data. This part replaces all placeholders with fully wired real-time data from the database and from the Zustand settings cache.

### Daily Overview Card

The Daily Overview card shows three metrics for today in the outlet configured timezone.

Total Sales Today — call GET /api/dashboard/summary to get this value. It is the sum of total_amount from all non-void, non-reopened receipts where billed_at is today. If a receipt was reopened and re-billed, count only the latest version (the current total_amount on the receipt row). Display in the outlet currency.

Total Bills Today — the count of non-void receipts where billed_at is today. Display as a plain integer.

New Customers Today — the count of customers where created_at is today and visit_count is 1 (their first ever visit). Display as a plain integer.

Show a loading skeleton for each metric while the data is being fetched. Show the actual values once loaded.

### Sales Color Indicator

The Daily Overview card must show a color indicator for Total Sales Today based on the daily_sales_target configured in Business Configuration. Three states as defined in the PRD:

If daily_sales_target is null or 0, show the Total Sales Today value in white (neutral state — no target configured).

If Total Sales Today is less than daily_sales_target, show the Total Sales Today value in the red color. Show a small label below: "Below today's target" in muted text.

If Total Sales Today is equal to or greater than daily_sales_target, show the Total Sales Today value in the green color. Show a small label below: "Target reached!" in muted text.

Read the daily_sales_target from the Zustand settings cache that was populated on login.

### Summary Details Panel

The Summary Details panel shows a breakdown of sales and payments filterable by time period. The filter tabs are: Today, Yesterday, This Month, Last Month. The active tab is highlighted with the accent color underline.

When a tab is selected, call GET /api/dashboard/summary with the corresponding date range. The panel shows:

Sales row — Total sales amount, Total expenses (hardcoded as "—" since expense tracking is not in v1), Total purchases (hardcoded as "—" since purchase tracking is not in v1).

Payment Summary section — shows the breakdown by payment mode. For each active payment mode, show its name and the total amount collected via that mode today. Also show: Cash, Card, UPI as named items (from the seeded payment modes), Other for any custom payment modes, Petty Cash as "—" (not in v1), and Today Bookings as the count of orders created today.

Show a loading skeleton while the data is being fetched. Show the actual values once loaded.

### Payment Summary Chart

Below the Summary Details panel, show a bar chart using Recharts BarChart showing the payment mode breakdown for the selected time period. Each bar represents one payment mode. The x-axis shows payment mode names. The y-axis shows the total amount collected. Bars use the accent color. Tooltips show exact amounts. The chart updates when the filter tab changes.

### Sales Graph

Show a Recharts BarChart showing the total sales for the last 10 days. Each bar represents one day. The x-axis shows dates formatted as "Apr 9", "Apr 10", etc. The y-axis shows total revenue. Bars use the blue color.

The chart data comes from GET /api/analytics/sales with a custom date range of the last 10 days. Use the same sales trend endpoint built in Sprint 17.

Show "Based on completed orders only" as a subtitle below the chart in muted text.

Clicking the chart navigates to the Analytics module.

### Top Selling Products

The Top Selling Products section shows the top 5 items by quantity sold today. Show as a simple ranked list: rank number on the left, item name in white text, variant name in muted text below it, and quantity sold on the right in the accent color.

Call GET /api/analytics/top-items with date_from and date_to both set to today and by = quantity. Use only the top 5 from the response.

If no items have been sold today, show: "No orders yet today." in muted text.

### Recent Activity Feed

The Recent Activity section shows the last 10 events from the audit_logs table. Show as a vertical feed of activity items. Each item shows a small icon on the left (choose a relevant lucide-react icon based on the action type), the action description in white text formatted in a human-readable way, the staff name who performed the action in the accent color, and the relative timestamp in muted text.

Translate the raw action strings into readable descriptions: ORDER_CREATED becomes "New order created", RECEIPT_GENERATED becomes "Bill generated", RECEIPT_VOIDED becomes "Receipt voided", STAFF_DEACTIVATED becomes "Staff account deactivated", MENU_ITEM_PRICE_CHANGED becomes "Menu price updated", etc. Create a comprehensive mapping for all action types defined throughout the application.

Call GET /api/dashboard/summary and include recent_activity in the response (the last 10 audit log entries). Update the feed in real time: set up a Socket.io listener for any event that would generate a relevant audit log entry and push a new activity item to the top of the feed, pushing the oldest item off the bottom. This makes the feed feel live during active service.

### Live Table Grid

The Live Table Grid section shows all active restaurant tables as mini-cards in a grid. This section is only shown for Dine-in outlet type. For QSR and Cloud Kitchen, replace this section with a "Live Order Count" KPI showing the count of currently active (non-billed, non-cancelled) orders.

For Dine-in, each table mini-card shows the table name and its current status with the color coding established in the Orders module: green (free), red (occupied), amber (billing pending). Show the elapsed time on occupied tables as a running timer.

Clicking any table card navigates to the Orders module and opens that specific table's view.

The table grid updates in real time via the existing Socket.io listeners for ORDER_CREATED, ORDER_STATUS_CHANGED, and RECEIPT_GENERATED events.

### Dashboard API Endpoint — Full Implementation

GET /api/dashboard/summary — requires ACCESS_DASHBOARD permission. Accepts an optional date parameter with values today, yesterday, this_month, last_month to determine the summary period. Also accepts a custom date range via date_from and date_to.

Returns a comprehensive object containing:

sales_today — total non-void receipt amounts for today.

bills_today — count of non-void receipts for today.

new_customers_today — count of customers where created_at is today and visit_count is 1.

payment_breakdown — an array of objects, one per active payment mode, each with mode name and total amount collected in the specified period.

total_sales_period — total sales for the selected period (used by the Summary Details panel).

recent_activity — the last 10 audit_log entries with user names resolved.

table_statuses — for Dine-in outlets, an array of all active tables with their current occupancy status derived from active orders.

low_stock_alert_count — the count of ingredients currently below their threshold (used as a quick indicator on the Dashboard).

The endpoint uses the existing indexes for performance. Do not run full table scans. Use idx_receipts_created for receipt queries, idx_orders_status for order queries, and idx_audit_entity for audit log queries.

### Real-Time Dashboard Updates

Set up the following Socket.io listeners on the Dashboard page frontend:

ORDER_CREATED — increment Total Bills counter cautiously (do not count unbilled orders in Total Sales, but update table grid status).

RECEIPT_GENERATED — update Total Sales Today, Total Bills Today, and table grid immediately.

ORDER_STATUS_CHANGED — update the table grid to reflect the new status color.

NOTICES_UPDATED — refresh the Notice Board.

LOW_STOCK_ALERT — increment the low stock alert count badge if shown on Dashboard.

All listeners must clean up on Dashboard unmount.

---

## What the App Should Look Like After This Sprint

The Dashboard is fully live and shows real data. Total Sales Today, Total Bills Today, and New Customers Today reflect the actual day's activity. The sales color indicator shows green when the target is met and red when it is not.

The Summary Details panel shows payment breakdowns for the selected period that match the actual receipts in the database.

The Sales Graph shows the last 10 days of revenue as real bars. Clicking it navigates to Analytics.

The Top Selling Products shows the actual top 5 items sold today. The Recent Activity feed shows the last 10 real audit events and updates in real time as new activity occurs.

The Live Table Grid shows real table statuses with running timers. Clicking a table navigates to that order in the Orders module.

The Notice Board shows real notices posted by Admin, filtered to the current user's role. New notices appear in real time without page refresh.

In Restaurant Settings, the Notices sub-section allows Admin to create, edit, and delete notices with the full modal. The Additional Charges section is fully functional with working Add, Edit, and Delete modals. The Custom Fields section allows Admin to add custom fields for orders and customers. Those fields dynamically appear in the relevant creation forms.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The Dashboard Total Sales Today must count only the current receipt row's total_amount, not version snapshots. Where receipts have been reopened and re-billed, only the latest total is counted. This is the same rule enforced in the Analytics module Summary tab.

Custom fields are rendered dynamically in order and customer creation forms by fetching the active custom fields on form mount. The forms must re-fetch custom fields when they are opened, not rely on stale cached data. This ensures newly added custom fields appear immediately in the forms without requiring an app restart.

The NOTICES_UPDATED Socket.io event must be emitted by every notice mutation (create, edit, delete) and the Dashboard notice board must refresh immediately when it is received. Do not require the user to reload the page to see new notices.

The Dashboard real-time listeners must be registered only when the Dashboard component is mounted. They must be cleaned up when the user navigates away from the Dashboard. Stale listeners that remain active after navigation cause duplicate updates in other modules.

The GET /api/dashboard/summary endpoint must be fast. Use indexed queries for all data fetches. If any query in the endpoint is taking more than 300ms in development with real data, optimize it before completing the sprint.

Do not build the electron-builder packaging configuration, app icons, or the final QA pass in this sprint. Those are all part of Sprint 20.
