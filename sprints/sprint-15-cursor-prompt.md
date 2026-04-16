# Sprint 15 — Customers Module
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 15. Sprints 1 through 14 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, complete Orders module, complete billing flow, complete Receipts module, and complete Stock module are all working.

In this sprint your job is to build the complete Customers module. The Customers module is a first-class sidebar module that manages customer profiles, tracks their order history and spending, and provides quick-add functionality during order creation. The loyalty points column exists in the schema from Sprint 2 but the loyalty redemption feature is deferred to a future version — the column is maintained and displayed but not yet functional for redemption.

After this sprint, staff can create and manage customer profiles, search for existing customers by name or phone, link customers to orders during creation, and view each customer's complete purchase history and spend statistics.

Read this entire prompt carefully before writing anything. The Customers module touches multiple other modules — it is referenced from the Orders module during order creation (built in Sprint 9), from the Receipts module for order history lookups, and from the billing flow where customer spend is auto-updated on every receipt generation.

---

## Customers Module Access Control

The Customers page is accessible to users with the ACCESS_ORDERS permission. This is intentional — the same roles that can create orders (Admin, Cashier, Waiter) should be able to look up and create customer profiles. Based on the default permission matrix this includes Admin, Cashier, and Waiter.

Kitchen Staff do not have ACCESS_ORDERS and therefore do not see the Customers sidebar icon and cannot access the Customers page. Use the ProtectedRoute component from Sprint 3 to enforce this. Users without ACCESS_ORDERS see the Access Denied screen.

The Customers sidebar icon must appear in the sidebar for all users with ACCESS_ORDERS. It uses the Users icon from lucide-react which was already set as the placeholder in Sprint 1.

---

## Customers Page Layout

The Customers page is a full content area page with no left sub-navigation panel. It has a top control bar at the top and the customer list as the main content area.

### Top Control Bar

The top control bar uses the card background color. It contains the following elements from left to right:

A search input that spans a significant portion of the bar with placeholder "Search by name, phone, or email…". The search is debounced at 300ms and triggers a server-side query. It searches across the customer name, phone, and email fields simultaneously.

A filter button with options to filter by customer status: All (default), Active Only, and Inactive Only. Show a badge on the filter button when a non-default filter is active.

An Add Customer button using the accent color on the far right. Clicking it opens the Add Customer modal described below.

### Customer List Table

The main content area shows customers as a table. The table has the following columns:

Customer Name — the customer name in white primary text. Clicking the name opens the customer detail view. If the customer is inactive (is_active = 0), show the name in muted text with a small "(Inactive)" label appended after the name.

Phone — the phone number in muted text. If no phone is set, show "—" in muted text.

Email — the email address in muted text. If no email is set, show "—" in muted text.

Total Spend — the total_spend value formatted in the outlet currency using the currency symbol from the Zustand settings cache. Divide the stored paise value by 100 for display. Show in white text.

Visits — the visit_count value. Show as a plain number with a subtle "visits" label in muted text beside it.

Last Visit — the last_visit timestamp formatted as a relative label like "2 days ago" or "Today at 14:30". If last_visit is null, show "No visits yet" in muted text.

Loyalty Points — the loyalty_points value. Show as a plain number with a small "pts" label in muted text. Add a tooltip on hover: "Loyalty redemption coming in a future version." Style the column in muted text to visually indicate it is not yet functional.

Status — an Active badge in green for is_active = 1 or an Inactive badge in muted grey for is_active = 0.

Actions — two icon buttons: an Edit button (pencil icon) and a Deactivate or Reactivate button (person with X or person with checkmark icon) depending on the current status. The Deactivate/Reactivate action is only available to users with CAN_MANAGE_STAFF permission since modifying customer status is an admin-level action. For Waiter and Cashier roles, hide the Deactivate/Reactivate button.

The table supports server-side pagination at 25 rows per page with Previous, Next, and page number indicator. Show a loading skeleton while data is being fetched.

Show the empty state when no customers exist: a centered users icon in the muted color with the message "No customers yet. Add your first customer to get started." with an Add Customer button below it.

Show the empty state when search returns no results: "No customers match your search." with a Clear Search button.

---

## Add Customer Modal

The Add Customer modal has the title "Add New Customer" and uses the modal background color. It contains the following fields:

Full Name — TextInput, required. Placeholder: "Customer full name."

Phone Number — TextInput, optional but strongly recommended since it is the primary lookup key. Placeholder: "Phone number (used for quick lookup at billing)." Validate format if entered: must be at least 7 characters, numeric with optional leading plus sign and spaces. Show inline validation as the user types. If the phone number matches an existing customer, show a warning inline: "A customer with this phone number already exists: [existing customer name]. Please verify before saving." This prevents duplicate profiles.

Email — TextInput, optional. Validate email format if entered. Show inline validation. Similar duplicate check: if the email matches an existing customer, show a warning.

Address — TextInput, optional. Placeholder: "Delivery address or location."

A Create Customer button using the accent color. Disabled until at least the Full Name field is valid. On submit, call POST /api/customers. On success, close the modal, add the new customer to the top of the customer list immediately, and show a success toast: "Customer profile created."

A Cancel button that closes the modal without saving.

---

## Edit Customer Modal

Clicking the Edit button on any customer row opens the Edit Customer modal with the title "Edit Customer — [Customer Name]". The modal shows the same fields as Add Customer but pre-filled with the current values.

The phone and email uniqueness checks in edit mode exclude the current customer from the check (so a customer editing their own number does not trigger a false duplicate warning).

A Save Changes button. On submit, call PUT /api/customers/:id. On success, update the customer row in the table immediately and show a success toast: "Customer profile updated."

---

## Deactivate and Reactivate Customer

When the Deactivate button is clicked on an active customer, show the ConfirmationModal with title "Deactivate Customer", description "This customer will be marked as inactive. Their profile and complete order history will be preserved. You can reactivate them at any time.", and the destructive Confirm button.

On confirm, call PUT /api/customers/:id with is_active set to 0. On success, update the customer row to show the Inactive badge and reduced opacity. Show a success toast: "Customer deactivated."

When the Reactivate button is clicked on an inactive customer, show the ConfirmationModal with title "Reactivate Customer", description "This customer will be marked as active again.", and the standard non-destructive Confirm button.

On confirm, call PUT /api/customers/:id with is_active set to 1. On success, update the row. Show a success toast: "Customer reactivated."

Historical receipts and orders linked to a deactivated customer are fully preserved. The customer_id foreign key on those records remains intact. Deactivation only hides the customer from the active customer list — it never erases any historical data.

---

## Customer Detail View

Clicking a customer name in the table opens the customer detail view. The detail view can be implemented as a right-side panel that slides in, or as a full-page replacement with a back button. Either approach is acceptable — choose the one that fits the layout better.

### Customer Profile Section

At the top of the detail view, show the customer's profile information in a card using the card background color:

A large circular avatar showing the first letter of the customer name in uppercase on the accent color background. The avatar is approximately 64 by 64 pixels.

Beside the avatar, show the customer name in white bold large text, the phone number below it in muted text, the email below that in muted text, and the address on the next line in muted text. If any of these fields are not set, omit that line entirely — do not show empty placeholders.

Show the customer status badge (Active or Inactive) next to the name.

Below the profile card, show a row of four statistics cards side by side. Each statistics card uses the card background color and shows a single metric prominently:

Total Spend card: shows the total_spend value formatted in the outlet currency with a wallet icon in the accent color at the top.

Total Visits card: shows the visit_count with a calendar icon in the blue color.

Loyalty Points card: shows the loyalty_points value with a star icon in the yellow color. Below the number, show "Redemption coming soon" in muted text to set expectations.

Last Visit card: shows the last_visit formatted as "DD/MM/YYYY" or "No visits yet" in muted text. Use a clock icon in the green color.

### Order History Section

Below the statistics cards, show the customer's complete order history. The section has the heading "Order History" in the yellow color.

Show the orders as a list or table. Each row shows: the receipt number as a clickable link in the accent color (navigates to the Receipts module and opens that specific receipt), the order date formatted as DD/MM/YYYY HH:MM, the order type badge, the payment status badge (PAID in green or NOT PAID in red), the payment mode in muted text, and the total amount.

Orders are sorted by most recent first. Paginate at 10 orders per page with Previous and Next buttons.

The order history is fetched from GET /api/customers/:id/orders which returns all receipts linked to this customer_id. Each row in the history represents one receipt. Include only receipts that are not voided in the default view. Show a small toggle above the history list labeled "Show Voided" that when activated includes VOID receipts in the list with a red VOID badge.

If the customer has no orders, show: "No order history yet." in the muted text with a centered empty state icon.

### Edit and Deactivate Actions in Detail View

In the top right of the detail view, show an Edit button (pencil icon) that opens the Edit Customer modal, and a Deactivate or Reactivate button depending on the customer's status. Both use the same flows described above.

---

## Quick-Add Customer During Order Creation

In Sprint 9, the order creation modals for Takeaway and Delivery included a "Search Customer" button. This sprint completes that integration.

When the "Search Customer" button is clicked in the Takeaway or Delivery order creation modal, expand an inline search section below the customer name and phone fields. Show a phone number input with placeholder "Search by phone number…" and a Search button.

When Search is clicked, call GET /api/customers?search=[phone]. If a matching customer is found, show the customer name and phone in a result card below the search input. The result card shows the customer name, their total spend, and their visit count in muted text. A "Use This Customer" button on the result card.

Clicking "Use This Customer" pre-fills the Customer Name and Customer Phone fields in the order creation modal with the found customer's data and sets the customer_id internally so the order is linked to the existing customer profile. The search section collapses back. Show a small green tag beside the name field: "Linked to existing customer profile."

If no customer is found for the searched phone number, show "No customer found with this phone number. You can create a new profile after the order." in muted text. This allows the order to proceed without a customer link, and the staff can create a customer profile later from the Customers module.

If the "Search Customer" integration was left as a stub in Sprint 9, complete it now.

---

## Auto-Update Customer Stats on Receipt Generation

The billing flow in Sprint 12 was designed to update customer stats when a receipt is generated. Specifically, in the receipt generation transaction (Step 6 of Sprint 12), the system increments visit_count by 1, adds total_amount to total_spend, and updates last_visit on the customers table. This was described in Sprint 12 but depends on the customers table which is now fully in play.

Verify that this auto-update is correctly implemented in the POST /api/orders/:id/bill endpoint from Sprint 12. If it was left as a stub or placeholder, complete it now. The update must happen inside the same database transaction as the receipt creation to ensure atomicity — if the receipt creation fails, the customer stats are not updated, and if the customer stats update fails, the receipt is rolled back.

Additionally, when a receipt is voided (Sprint 13), the customer stats should ideally be decremented. However, this is complex and for v1, voiding a receipt does not reverse customer stats. Add a code comment in the void endpoint noting this limitation.

---

## API Endpoints for This Sprint

GET /api/customers — requires ACCESS_ORDERS permission. Accepts query parameters: search (string that searches name, phone, and email simultaneously), status (all, active, inactive), page (default 1), limit (default 25). Returns paginated customer records with all fields. For search queries, use SQLite LIKE operator on all three fields with OR logic. Returns total_count and total_pages for pagination.

POST /api/customers — requires CAN_CREATE_ORDER permission (since creating a customer is part of the order creation flow). Accepts name, phone (optional), email (optional), address (optional). Validates phone uniqueness if provided — if phone already exists, return a 409 Conflict with the existing customer name in the error message so the frontend can show the warning. Validates email uniqueness if provided similarly. Creates customer with loyalty_points = 0, total_spend = 0, visit_count = 0. Creates audit log entry CUSTOMER_CREATED. Returns the created customer.

PUT /api/customers/:id — requires CAN_CREATE_ORDER permission for updating name, phone, email, address. Requires CAN_MANAGE_STAFF permission for updating is_active (deactivate/reactivate). Implement both permission levels in the same endpoint by checking which fields are being updated: if only is_active is being updated, check CAN_MANAGE_STAFF. If profile fields are being updated, check CAN_CREATE_ORDER. Partial update — only update fields present in the request body. Validates phone and email uniqueness excluding the current customer. Creates audit log entry CUSTOMER_UPDATED. Returns the updated customer.

GET /api/customers/:id — requires ACCESS_ORDERS permission. Returns the full customer profile including all statistics fields. Also returns the four statistics (total_spend, visit_count, loyalty_points, last_visit) which are stored columns and do not need to be computed.

GET /api/customers/:id/orders — requires ACCESS_ORDERS permission. Returns all receipts linked to this customer_id. Accepts query parameters: include_voided (boolean, default false), page (default 1), limit (default 10). Returns receipts with receipt_number, billed_at, order_type, payment_status, payment_mode name, total_amount. Sorted by billed_at descending. Uses the idx_receipts_customer index defined in Sprint 2.

GET /api/customers/check-phone — requires authentication. No special permission beyond being logged in. Accepts phone as a query parameter. Returns whether the phone number is already in use and if so returns the existing customer name. Used for the real-time duplicate check in the Add and Edit modals.

GET /api/customers/check-email — same pattern as check-phone but for email.

---

## Zustand Store for Customers

Create a lightweight customers Zustand store. It needs to hold only the following:

A selectedCustomerId field that stores the id of the customer currently being viewed in the detail view. This allows navigation from other modules (like the Receipts module's "View Customer" if added later) to deep-link into the detail view.

A customerSearchResults array used by the quick-add search in the order creation modal. This avoids prop drilling the search results through multiple component layers.

---

## Integration with Other Modules

The Customers module must integrate cleanly with the existing modules:

With the Orders module: the quick-add customer search in order creation modals is completed in this sprint as described above. Ensure that when a customer is linked to a Takeaway or Delivery order during creation, the customer_id is included in the POST /api/orders body and stored on the order record.

With the Receipts module: the receipt number links in the Customer Order History section must navigate to the Receipts module and open the specific receipt detail view. Implement this the same way as the Orders HISTORY tab receipt links from Sprint 13 — pass the receipt_id as a navigation parameter and have the Receipts module open that receipt's detail view on mount.

With the Billing flow: customer stats auto-update is verified and completed as described in the auto-update section above.

---

## What the App Should Look Like After This Sprint

When any user with ACCESS_ORDERS navigates to the Customers page via the sidebar, they see the customer list table. If no customers exist, the empty state is shown with the Add Customer button.

Clicking Add Customer opens the modal. Typing a phone number that already exists shows the duplicate warning inline before saving. Creating a customer successfully adds them to the top of the list.

Searching in the top bar filters the list in real time by name, phone, or email.

Clicking a customer name opens the detail view showing the profile card with their stats (total spend, visits, loyalty points, last visit) and the order history list below. Clicking a receipt number in the history navigates to that receipt in the Receipts module.

In the order creation flow for Takeaway and Delivery, clicking "Search Customer" in the modal and entering a phone number finds the existing customer and links them to the order. The order creation modal shows the linked customer tag.

After a bill is generated for an order linked to a customer (Sprint 12), that customer's total_spend increases by the bill amount, their visit_count increments by 1, and their last_visit updates to the billing timestamp. These changes are visible immediately in the customer detail view.

The Deactivate action for Admin users works correctly with the confirmation modal. Deactivated customers show with muted styling and the Inactive badge but their full history remains accessible.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The phone number uniqueness check must be enforced at the database level (the UNIQUE constraint exists on the phone column from Sprint 2) and also shown as a user-friendly warning in the UI before submission. Never rely on the UNIQUE constraint error as the sole feedback mechanism — always show the duplicate warning proactively using the check endpoint as the user types.

The customer stats (total_spend, visit_count, last_visit) must only be updated inside the receipt generation transaction in Sprint 12. They must never be manually edited through the Edit Customer modal. Hide these fields from the Edit Customer modal entirely — they are read-only computed stats.

The loyalty_points column is displayed throughout the module but no redemption logic exists in v1. Every place loyalty points are shown must have the "Redemption coming soon" tooltip or similar messaging to avoid confusing staff. Never show a Redeem button or any redemption UI.

The GET /api/customers/:id/orders endpoint must use the idx_receipts_customer index defined in Sprint 2. Do not run unindexed queries on the receipts table filtering by customer_id.

The quick-add customer search during order creation must work without navigating away from the order creation modal. The search, results display, and customer linking must all happen inline within the same modal. The user must never be taken to a different page during order creation.

Deactivating a customer does not affect any existing orders, receipts, or history records. The customer_id on those records remains intact and all history remains fully accessible. Only the is_active flag changes.

Do not build the Discounts and Coupons management module or the Analytics module in this sprint. Those are built in Sprints 16 and 17 respectively.
