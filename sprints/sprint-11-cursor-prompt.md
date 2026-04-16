# Sprint 11 — Orders Module: History Tab & Order Lifecycle
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 11. Sprints 1 through 10 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, Orders module with order creation, POS-facing menu view, Kitchen view, Add to List modal, and the complete KOT sending flow are all working.

In this sprint your job is to build two remaining pieces of the Orders module: the complete order lifecycle management (Mark Complete flow, order cancellation, and all status transition rules) and the HISTORY tab with its full search, filter, and read-only detail view. After this sprint the Orders module is fully complete.

Read this entire prompt carefully before writing anything. The order lifecycle rules have important distinctions between what Complete means versus what Billed means, and these must be implemented precisely because the Receipts module in Sprint 12 depends on them.

---

## Order Lifecycle — Complete Implementation

The order lifecycle is the set of status transitions an order goes through from creation to completion. Several lifecycle actions were partially scaffolded in earlier sprints. This sprint completes all of them.

### Status Definitions and Visual Treatment

Every order in the system has one of the following statuses. Each status has a specific visual treatment in the Orders module UI that must be applied consistently across the ALL, TAKEAWAY, DELIVERY, and TABLES sub-sections.

PENDING means the order has been created but no KOT has been sent yet. Show this status with a muted grey badge.

IN_PROCESS means at least one KOT batch has been sent and the kitchen is preparing the food. Show this with an orange badge.

COMPLETED means the waiter or cashier has explicitly marked the order as done — all food has been served. Show this with a blue badge. Critically, COMPLETED does not release the table and does not generate a receipt. The table remains occupied. This is an intermediate state before billing.

BILLED means a receipt has been explicitly generated for this order. The table is released only at this point. Show this with a green badge. BILLED orders do not appear in the active orders grid — they are only visible in the HISTORY tab and the Receipts module.

CANCELLED means the order was terminated before or after completion. Show this with a red badge.

### Mark Complete Action

The Mark Complete action is available on active orders (status PENDING or IN_PROCESS). It is accessible from two places: a "Mark Complete" button visible when a waiter or cashier opens an order in the active orders view, and from a long-press or kebab menu on the order card in the ALL, TAKEAWAY, and DELIVERY grids.

Only users with CAN_MARK_ORDER_COMPLETED permission can trigger this action. Based on the default permission matrix this includes Admin, Cashier, and Waiter.

When Mark Complete is tapped, show the ConfirmationModal with title "Mark Order Complete", description "This will mark the order as completed and ready for billing. The table will not be released until a bill is generated.", and the standard Confirm button.

On confirm, call PUT /api/orders/:id/status with status COMPLETED. On success, update the order card to show the blue COMPLETED badge. The table card changes to an amber border in the TABLES sub-section to indicate billing is pending. Show a success toast: "Order marked as complete. Proceed to billing when ready."

The Mark Complete action must be blocked if there are any staged unsent items currently in the Zustand staged state for this order. If blocked, show an error toast: "You have unsent items. Please send them to the kitchen or remove them before marking the order complete."

### Generate Bill Access Point

From the active orders view, when an order has COMPLETED status, show a "Generate Bill" button in place of or alongside the Mark Complete button. This button navigates to the billing screen which is built in Sprint 12. In this sprint, the Generate Bill button exists and is visible on COMPLETED orders but it navigates to a placeholder billing page that says "Billing — Coming in Sprint 12."

Only users with CAN_MARK_ORDER_COMPLETED permission can see and use the Generate Bill button. This matches the permission used for billing in Sprint 12.

The Generate Bill option must also be accessible from the order card kebab menu in the ALL, TAKEAWAY, and DELIVERY grids for COMPLETED orders.

### Order Cancellation

Order cancellation is available for orders with status PENDING, IN_PROCESS, or COMPLETED. It is not available for BILLED orders (which must go through the Receipt void flow in Sprint 13) or already CANCELLED orders.

Only users with CAN_CANCEL_ORDER permission can cancel an order. Based on the default permission matrix this includes Admin and Cashier. Waiters cannot cancel orders.

The cancel action is accessible from the kebab menu on the order card and from inside the active order view.

When Cancel Order is tapped, show the ConfirmationModal with title "Cancel Order", description "This order and all its items will be cancelled. If this order has been sent to the kitchen, the kitchen will be notified of the cancellation. This action cannot be undone.", and the destructive Confirm button. Add an optional TextInput inside the modal for a cancellation reason. The reason field has the placeholder "Reason for cancellation (optional)".

On confirm, call POST /api/orders/:id/cancel with the optional reason in the request body.

The cancellation endpoint on the server must do the following in a single database transaction:

Update the order status to CANCELLED. Set cancelled_at to the current timestamp. Set cancelled_by to the current user id from the JWT. Set cancel_reason to the submitted reason if provided.

If the order had any items that were already KOT'd (order_items with non-null kot_sent_at and is_cancelled = 0), emit a cancellation KOT event to the kitchen for each such item, or emit a single ORDER_CANCELLED event that the kitchen display handles by showing a prominent cancellation notice for that order.

Create an audit log entry with action ORDER_CANCELLED, the order id, the user id, and the cancellation reason.

Emit an ORDER_STATUS_CHANGED Socket.io event to all clients with the new CANCELLED status.

On the frontend after successful cancellation, remove the order card from the active orders grid immediately. Show a success toast: "Order cancelled."

### Stock Reversal on Cancellation

If the order being cancelled has already reached COMPLETED status, it means the billing flow may have already been triggered but not completed (billing is Sprint 12). For this sprint, since billing is not yet built, no stock deductions have happened. Therefore stock reversal on cancellation is not needed in this sprint. Add a code comment where reversal would happen noting that this is handled when the stock module is wired in Sprint 14.

### Preventing Double Billing

An order can only be billed once. Once a receipt exists for an order (order status is BILLED), the Generate Bill button must not appear for that order anywhere in the Orders module. The order is only visible in HISTORY at that point.

---

## Active Order Detail View

When a waiter or cashier clicks an active order card (any status except BILLED and CANCELLED), it opens the active order detail view. This is the view from which Mark Complete and Generate Bill are triggered.

The active order detail view replaces the right content panel. It shows:

A header with the order context (table name or customer reference), the current status badge, and the elapsed time since the order was created as a running timer.

Below the header, a summary of all order items. Group items by KOT batch. For each KOT batch, show a batch header: "KOT #N — Sent at HH:MM" in muted text. Below each batch header, show the items in that batch with their quantities, variant names, modifier summaries, and kitchen notes. Show cancelled items with a strikethrough and red CANCELLED label.

Below the items summary, show the running subtotal calculated from all non-cancelled items and their modifiers. Show the line: "Subtotal: Rs.[amount]" in white text. Do not show tax or final total here — that is for the billing screen.

At the bottom of the detail view, show the action buttons. If status is PENDING or IN_PROCESS, show a "Add More Items" button (navigates to POS menu view for this order) and a "Mark Complete" button. If status is COMPLETED, show an "Add More Items" button and a "Generate Bill" button. The Cancel Order option is always in a kebab menu in the top right of the detail view header for users with CAN_CANCEL_ORDER permission.

A back button at the top left returns to the Orders grid without any action.

---

## HISTORY Tab

The HISTORY tab is a read-only log of all orders in the system — every order type, every status — within a selected date range. It is accessible from the left sub-navigation panel of the Orders module by all roles with ACCESS_ORDERS permission except Kitchen Staff who have no access to HISTORY.

### Access Control for HISTORY

Apply role-based filtering and date range limits in the HISTORY tab:

Admin can see all orders from all staff across the full date range up to 365 days.

Cashier can see all orders across all staff but is limited to a 31-day date range maximum.

Waiter can see only orders they personally created (where created_by matches their own user id) and is limited to a 31-day date range maximum.

Kitchen Staff have no access to HISTORY. The HISTORY tab must not appear in the left sub-navigation panel for Kitchen Staff at all.

### HISTORY Tab Layout

The HISTORY tab layout has three parts: a search bar at the top, a filter trigger button beside the search bar, and the order list below.

The search bar supports lookup by Order ID, Customer Name, Table Number, and Staff Name. The search is debounced at 300ms. No full page reload occurs on each keystroke.

The filter trigger button opens the filter modal described below. Show a badge on the filter button indicating how many filters are currently active, for example "Filters (2)" when two filter groups have non-default values applied.

The order list is a flat scrollable list of order entries. For each order show: the Order ID formatted as a clickable link, the Order Type badge (Dine-in, Takeaway, Delivery), the Table or Reference (table name for dine-in, customer name or N/A for others), the Customer Name if available, the Date and Time formatted as DD/MM/YYYY HH:MM:SS in the outlet configured timezone, the Status badge with the color coding defined above, the Total Amount showing the running subtotal for orders without a receipt or the final billed amount for BILLED orders, and a Receipt Linked column showing "View Receipt" as a clickable link for orders that have an associated receipt in the receipts table.

The list must be paginated server-side. Show 25 entries per page with Previous and Next buttons and a page indicator showing the current page and total pages.

If no orders match the current search and filters, show the empty state: "No orders match your search." with a Clear Filters button.

### Filter Modal

The filter modal is triggered by the Filters button in the HISTORY tab. The modal covers 80 percent of the screen width. The sidebar remains visible and functional while the modal is open. The area outside the modal is dimmed and non-interactive while the modal is open.

The modal closes in two ways: clicking the Apply Filters button inside the modal, or clicking anywhere outside the modal. Both methods apply the currently selected filters and close the modal.

A Clear All button inside the modal resets all filter checkboxes to their default state instantly without closing the modal.

Every filter option shows a checkbox beside it indicating its current active state. All options are visible at once with no nested dropdowns inside the modal.

The filter groups and options are:

Time Range group with options: Today (default), Past Hour, Last 7 Days, Current Month, Previous Month, and Custom Range. When Custom Range is selected, show two date pickers for from and to dates. The maximum custom range is 31 days for Cashier and Waiter roles and 365 days for Admin. For Admin, show this limit information as helper text below the date pickers.

Order Type group with options: All (default), Dine-in, Takeaway, Delivery. Only one option can be active at a time in this group.

Status group with options: All (default), Pending, In Process, Completed, Billed, Cancelled. Multiple options can be active simultaneously in this group.

Party Size group with options: Any (default), 1 to 2 persons, 3 to 5 persons, 6 to 10 persons, 10 plus persons. This filter uses the seats column of the associated restaurant_table. For Takeaway and Delivery orders which have no table, the Party Size filter has no effect. When the Order Type filter is set to Takeaway or Delivery, the Party Size options are all automatically disabled and shown in muted color with a tooltip: "Party size filter does not apply to Takeaway or Delivery orders."

The Past Hour filter shows all orders created within the last 60 minutes from the current time regardless of the date component. It is additive with other filters.

### HISTORY Order Detail View

Clicking any order row in the HISTORY list opens a read-only order detail view. This view slides in from the right or opens as a full-panel replacement of the list view with a back button to return to the list.

The detail view shows:

The order header: Order ID, Order Type badge, Status badge, Created At timestamp, Completed At timestamp if applicable, Cancelled At and reason if applicable.

The staff information: Created By (staff name), and Cancelled By if applicable.

The full order timeline: a vertical list of timestamped events showing when the order was created, when each KOT batch was sent (with the kitchen note per batch), when the order was marked complete, and when it was billed or cancelled.

The complete line items: grouped by KOT batch with batch headers. Each item shows the item name, variant name, modifiers, quantity, unit price, and line total. Cancelled items are shown with strikethrough. The notes for each item are shown below the item in muted text.

The order subtotal calculated from all non-cancelled items.

A link to the associated receipt if one exists: "View Receipt →" in the accent color. Clicking this navigates to the Receipts module and opens that specific receipt detail. This navigation is implemented by passing the receipt_id as a URL parameter to the Receipts module route.

No editing is possible from this view. It is strictly read-only. A clear "Read Only" indicator in muted text should appear near the top of the detail view to communicate this to staff.

---

## Real-Time Updates Completion

This sprint completes the real-time update wiring for the Orders module. Add the following Socket.io event handling to the Orders module frontend that was not covered in Sprint 9:

ORDER_STATUS_CHANGED events that transition an order to COMPLETED must update the relevant table card border from red to amber in the TABLES sub-section and update the status badge on order cards in the ALL, TAKEAWAY, and DELIVERY sub-sections.

ORDER_STATUS_CHANGED events with CANCELLED status must remove the order card from all active sub-sections and update the table card to available (green border) if it was a dine-in order.

ORDER_CANCELLED events (if emitted separately from ORDER_STATUS_CHANGED) must trigger the same removal logic.

Ensure all Socket.io listeners in the Orders module use a single registration point and clean up correctly on component unmount. No duplicate listeners.

---

## API Endpoints for This Sprint

POST /api/orders/:id/cancel — requires CAN_CANCEL_ORDER permission. Accepts an optional reason string. Validates the order is in a cancellable status (PENDING, IN_PROCESS, or COMPLETED). In a single transaction: updates order status to CANCELLED, sets cancelled_at, cancelled_by, and cancel_reason. Emits ORDER_STATUS_CHANGED with CANCELLED status. Creates audit log entry ORDER_CANCELLED. Returns the updated order.

GET /api/orders with enhanced query support — the existing GET /api/orders endpoint from Sprint 9 must be extended to support HISTORY tab queries. Add support for these additional query parameters: search (string that searches order id, customer name, table name, and created_by staff name), date_from and date_to (ISO date strings for custom range), status (comma-separated list of statuses), order_type, party_size_min and party_size_max (integers for the party size filter), created_by (integer user id for Waiter role filtering), page (integer default 1), limit (integer default 25). The endpoint must apply the role-based filtering automatically based on the JWT: if the user is a Waiter, always add a created_by filter matching their own user id regardless of what created_by parameter is submitted. Return paginated results with total_count and total_pages in the response.

GET /api/orders/:id — this endpoint was built in Sprint 10 for the Add to List modal. Extend it to also return the order timeline events (created_at, each kot_batch sent_at, completed_at, cancelled_at, billed_at from the associated receipt) as a structured timeline array. This timeline data is used by the HISTORY order detail view.

---

## Zustand Store Updates

Update the orders Zustand store to track the current active HISTORY filters so they persist when the user navigates away from the HISTORY tab and returns. Store the filter state including the selected time range, order type, status list, and party size option. When the user re-opens the HISTORY tab, restore the previously applied filters.

Add a currentDetailOrder field to the store that holds the currently open order detail (whether from the active order view or the HISTORY detail view). This allows the detail view to stay mounted with data while the user navigates within the Orders module.

---

## What the App Should Look Like After This Sprint

When a waiter marks an order as complete, the order card changes from the orange IN_PROCESS badge to the blue COMPLETED badge. The table card in TABLES changes from red to amber. The Generate Bill button appears on the order.

When an admin or cashier cancels an order, the confirmation modal with optional reason field appears. On confirm, the order card disappears from the active grid and a success toast is shown.

Clicking the HISTORY tab in the Orders module left panel shows the flat paginated list of all orders. The search bar filters results in real time. The Filters button opens the full filter modal with all four filter groups. Applying filters updates the list immediately. Clicking any order row opens the read-only detail view with the full timeline and line items.

For Waiter role, the HISTORY tab shows only their own orders. For Kitchen Staff, the HISTORY tab does not appear in the navigation at all.

The "View Receipt" link in HISTORY correctly identifies orders that have an associated receipt and provides a navigation link.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The distinction between COMPLETED and BILLED is critical. COMPLETED means food is served and billing is ready to happen. BILLED means a receipt has been generated and the table is released. Never conflate these two statuses. The table is released only on BILLED, not on COMPLETED.

The HISTORY tab must use server-side pagination. Do not fetch all orders and paginate client-side. For large restaurants with months of data, client-side pagination would be unacceptably slow.

The Waiter role restriction in HISTORY (own orders only) must be enforced on the server side by always adding the created_by filter based on the JWT user id. The frontend filter UI for Waiters must not show a user selector option since they can only see their own orders.

The Party Size filter auto-disable when Order Type is Takeaway or Delivery must work correctly in the filter modal. Disabled options must be visually distinct and show the explanatory tooltip.

The filter modal must apply filters both when the Apply Filters button is clicked and when the user clicks outside the modal. Both code paths must produce identical results.

The HISTORY order detail view is strictly read-only. No buttons or actions that modify data must appear in this view. The only actionable element is the View Receipt navigation link.

Do not build the billing screen, the Receipts module, or the Stock module in this sprint. The Generate Bill button in this sprint navigates to a placeholder only. Full billing is built in Sprint 12.
