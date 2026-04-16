# Sprint 10 — Orders Module: Add to List Modal & KOT Flow
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 10. Sprints 1 through 9 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, and the Orders module with order creation, POS-facing menu view, and Kitchen view are all working.

In this sprint your job is to build two tightly connected features that complete the core order workflow: the Add to List modal and the KOT sending flow. The Add to List modal is the interface where waiters review their staged items, adjust quantities and notes, and dispatch orders to the kitchen. The KOT flow is what actually persists order items to the database and notifies the kitchen in real time. Together these two features close the loop between a waiter browsing the menu and the kitchen receiving a clear, actionable ticket.

After this sprint, a waiter can browse the menu, stage items, open the Add to List modal to review and adjust everything, send the KOT to the kitchen, and the kitchen display updates in real time with the new order.

Read this entire prompt carefully before writing anything. The KOT flow has strict rules about idempotency, delivery failure handling, and what happens to the database at each step. All of these rules must be implemented exactly as specified.

---

## Add to List Modal

The Add to List modal is opened by tapping the "Add to List (N)" button in the header of the POS-facing menu view. It was described as a concept in Sprint 9 — in this sprint you are building it fully.

### Modal Appearance

The Add to List modal opens as a large modal that covers most of the screen. It does not open as a full-page replacement — the POS-facing menu view is still visible but dimmed behind the modal overlay. The modal uses the modal background color and has a fixed height with internal scrolling for the order list if it overflows.

The modal has a header, a scrollable order list in the middle, a running total section at the bottom, and a KOT button at the very bottom.

### Modal Header

The header of the modal shows the context label prominently — "Table 5" for dine-in, the customer name or "Takeaway Order" for takeaway, or the customer name or "Delivery Order" for delivery. Below the context label show the current date and time in muted text. A close button (X icon) sits in the top right corner of the header. Closing the modal returns the waiter to the POS-facing menu view without discarding any staged items. The staged items remain intact in Zustand state.

### Order List

The order list shows all items currently staged for this order. This includes two categories of items that must be displayed differently:

The first category is items that have already been sent to the kitchen in a previous KOT batch for this order. These items have been persisted to the database in order_items and their kot_sent_at is not null. Show these items with a subtle "Sent to Kitchen" label in the green color as a badge on the right side of their row. These items are not removable and their quantity cannot be decreased below what was already sent — more on this below.

The second category is items that are currently staged in Zustand state and have not yet been sent. These are the new items the waiter has added since the last KOT was sent or since the order was created. These items have full editing capabilities.

Each item row in the order list shows the following elements:

The item name in white bold text and the variant name below it in muted text. For example "Burger" in bold and "(Large)" in muted text below it.

Below the variant name, show each selected modifier as a small tag or line in muted text, for example "Extra Cheese x2" and "No Onions x1". Free modifiers show the modifier name without a price. Paid modifiers show the modifier name and the price contribution.

On the right side of the row, show the quantity controls. For items not yet sent, show a minus button, the quantity number in white text, and a plus button. The minus button decreases quantity by 1 down to a minimum of 1. Decreasing to 0 is not allowed via the minus button — to remove an item, the waiter must use the remove button. The plus button increases quantity.

Below the quantity controls on the right, show the line total for this item in white text. The line total is calculated as (variant price + sum of modifier prices * modifier quantities) * item quantity.

For items that have already been sent, show the quantity as a plain non-editable number and show the "Sent to Kitchen" badge. Do not show quantity controls for sent items.

A note field below the item details (for both sent and unsent items). Show an inline TextInput with placeholder "Add kitchen note…" in a compact style. Notes are optional. For sent items, the note can still be edited since kitchen notes can be updated at any time. Notes are printed on the KOT and are for kitchen staff only — they do not appear on the customer invoice. Notes are saved to order_items when the KOT is sent or when the note field loses focus.

A remove button (trash icon) on the far right of the row for items not yet sent. Tapping it shows a brief inline confirmation — not a full modal, just an "Are you sure? Remove" inline prompt — and on confirm removes the item from the staged Zustand state.

For sent items, there is no remove button. If a waiter needs to cancel a sent item, that is handled through the order modification rules described later in this sprint.

### Running Total Section

At the bottom of the modal above the KOT button, show a running total section. This section shows:

The subtotal calculated from all items in the order — both sent items (loaded from the database) and newly staged items (from Zustand state). The subtotal is the sum of all line totals. Show it as "Subtotal: Rs.[amount]" using the currency symbol from the Zustand settings cache.

Do not show tax or final total in the Add to List modal. Tax and final total are calculated at billing time. The Add to List modal only shows the subtotal as a running reference for the waiter.

A note below the subtotal in muted text: "Final total including tax and discounts will be calculated at billing." This sets the correct expectation.

### KOT Button

The KOT button is a full-width button at the very bottom of the modal using the accent color with the label "Send to Kitchen". 

The KOT button must be disabled with an explanatory tooltip when there are no new unsent items in the staged list. If all items in the modal have already been sent to the kitchen and no new items have been staged since, the button shows as disabled with the tooltip "No new items to send. Add items from the menu first."

When the KOT button is enabled and tapped, the KOT sending flow begins. This is described in detail below.

### Editing Item Quantities in the Modal

When a waiter increases the quantity of an unsent item using the plus button, the quantity updates in Zustand state immediately and the line total recalculates.

When a waiter decreases the quantity of an unsent item using the minus button down to 1, the quantity updates in Zustand state and the line total recalculates.

When a waiter increases the quantity of an already-sent item, the system treats this as adding a new line entry for the same item — it does not modify the sent entry. Instead, a new row appears in the unsent section with the quantity representing the additional amount. This prevents modifying historical KOT records. For example, if 1 Burger Large was already sent, and the waiter increases the quantity to 2, a new unsent row "Burger (Large) x1" appears in the unsent section.

### Loading Sent Items into the Modal

When the Add to List modal opens, it must fetch the current state of the order from the database to show all previously sent items. Call GET /api/orders/:id to get the full order detail including all order_items with their kot_sent_at values. Items with a non-null kot_sent_at are already sent. Items with a null kot_sent_at have been persisted to the database but not yet KOT'd — though in the current flow, items are only persisted at KOT time, so in practice all database items will have kot_sent_at set.

Merge this database state with the current Zustand staged state to produce the full order list displayed in the modal: database items first (shown as sent), then Zustand staged items (shown as unsent and editable).

---

## KOT Sending Flow

When the waiter taps "Send to Kitchen", the following sequence of operations must happen in order. If any step fails, the appropriate error must be surfaced to the waiter and the KOT must not be silently dropped.

### Step 1 — Persist Unsent Items to the Database

Before creating a KOT batch, persist all currently staged unsent items to the database. For each item in the Zustand staged state for this order, call POST /api/orders/:id/items with the item details.

The POST /api/orders/:id/items endpoint accepts the variant_id, quantity, optional notes, and an optional modifiers array. For each modifier in the modifiers array, include the modifier_id and quantity.

The endpoint must perform the following on the server side for each item:

Fetch the variant's current price, the item's name, the variant's name, and the item's is_taxable flag from the database at this exact moment. These become the snapshot values stored in order_items. The price_snapshot, item_name_snapshot, variant_name_snapshot, and is_taxable_snapshot columns in order_items are populated from the live database values at the time of this API call — not from the Zustand staged values. This is a critical safety mechanism: even if the POS data cache was slightly stale, the actual stored snapshot always reflects the real database value at the moment of persisting.

Insert a row into order_items with all the snapshot values, the quantity, and the notes. The kot_sent_at column is left null at this stage.

For each modifier in the modifiers array, insert a row into order_item_modifiers with the modifier_id, the modifier name snapshot fetched from the database, the modifier price snapshot, and the quantity.

Return the created order_item id and all snapshot values.

All item persists for a single KOT batch should be done in a single database transaction. If any item fails to persist (for example, a variant has been deleted between when the waiter staged it and now), roll back all persists for this batch and return an error to the frontend. Show an error toast: "One or more items are no longer available. Please review your order." The waiter can then remove the unavailable item from the staged list manually.

### Step 2 — Create the KOT Batch

After all items are successfully persisted, create a KOT batch by calling POST /api/orders/:id/kot.

The POST /api/orders/:id/kot endpoint accepts an array of order_item_ids representing the items to include in this KOT batch. These are the IDs of the items just persisted in Step 1.

On the server, insert a row into kot_batches with the order_id, sent_by (from the JWT), sent_at as the current timestamp, and delivery_status as SENT. Then insert rows into kot_batch_items for each order_item_id in the submitted array.

Update the kot_sent_at column on each order_item included in this batch to the current timestamp.

Generate a unique kot_event_id as a UUID for this KOT batch. Store this in the kot_batches table as an additional column if not already present, or include it in the Socket.io event payload. This ID is used by the kitchen display to detect and ignore duplicate events.

After the database operations succeed, emit the KOT_SENT Socket.io event. Use emitToAll from Sprint 6. The KOT_SENT event payload must include: the order_id, the kot_batch_id, the kot_event_id UUID, the table_id (null for takeaway and delivery), the order_type, the customer_name or reference if available, and the complete items array. The items array in the payload must contain for each item: the order_item_id, the item_name_snapshot, the variant_name_snapshot, the quantity, the notes, and the modifiers array with each modifier's name snapshot and quantity.

Return the created kot_batch with its id and the full items payload.

### Step 3 — Update the Order Status

If the order is currently in PENDING status, automatically update it to IN_PROCESS after the KOT batch is created and emitted successfully. Emit an ORDER_STATUS_CHANGED Socket.io event to all clients reflecting this status change.

If the order is already IN_PROCESS or COMPLETED, do not change the status.

### Step 4 — Handle Post-KOT UI

After the KOT_SENT event is emitted and the API returns success:

Close the Add to List modal automatically.

Clear the Zustand staged items for this order_id since those items have now been persisted and KOT'd.

Navigate the waiter back to the Orders module main view (the ALL sub-section), not back to the POS-facing menu view.

Show a success toast notification: "Order sent to kitchen."

Update the table card or order card in the Orders grid to reflect the IN_PROCESS status if it changed.

---

## KOT Delivery Failure Handling

KOT delivery must never fail silently. Implement the following failure handling:

### Primary Path Failure

If the POST /api/orders/:id/kot API call itself fails (server error, network error), show an error toast: "Failed to send order to kitchen. Please try again." The Add to List modal remains open so the waiter can retry. The items that were persisted in Step 1 remain in order_items with kot_sent_at as null — they have been saved but not KOT'd yet. On retry, Step 1 is skipped for items that are already in the database (detect this by checking if the item already exists in order_items without a kot_sent_at), and Step 2 is retried.

### KOT Delivery Status Tracking

After the KOT_SENT event is emitted, the server should monitor whether the kitchen display acknowledges receipt. For this sprint, implement a simplified version: if the Socket.io emit itself succeeds (meaning at least one client received it), update the delivery_status on the kot_batch to SENT. If no clients are connected (the kitchen display is offline), update delivery_status to QUEUED and set up an automatic retry.

### Retry Logic

If the KOT delivery_status is QUEUED, set up a server-side retry mechanism. Every 30 seconds, check for any kot_batches with delivery_status QUEUED or FAILED and retry emitting the KOT_SENT event. Increment the retry_count on each attempt. If the retry succeeds (a client acknowledges), update delivery_status to DELIVERED. After 5 failed retries, update delivery_status to FAILED and emit a notification event that creates a KOT_FAILURE notification in the notification bell system from Sprint 6.

The KOT_FAILURE notification payload must include: the order_id, order_type, table name or customer reference, and the kot_batch_id. The notification bell will show this to all users with CAN_SEND_KOT permission as configured in Sprint 6.

### Fallback Path

If the primary Socket.io path fails, attempt a direct peer-to-peer WebSocket message to the kitchen display's last known IP. This fallback is best-effort for this sprint — attempt it once and log the result. The primary retry mechanism handles persistent failures.

---

## Order Item Modification After KOT

After a KOT has been sent, the waiter may need to modify the order. The rules for this are strict and must be implemented exactly.

### Adding New Items After KOT

Adding new items after a KOT has been sent is fully allowed. The waiter returns to the POS-facing menu view (by tapping the table card in the Orders grid which resumes the order), stages new items, and then opens the Add to List modal again. The modal shows the previously sent items with the "Sent to Kitchen" badge and the new staged items without the badge. The KOT button sends only the new items as a new KOT batch. The kitchen receives only the new items in the new KOT — it does not re-receive previously sent items.

### Cancelling a Sent Item

If a waiter needs to cancel an item that has already been sent to the kitchen, this is treated as a modification. The frontend shows a "Cancel Item" option accessible from a long-press or a context menu on sent items in the Add to List modal. This is separate from the remove button which only applies to unsent items.

When "Cancel Item" is tapped on a sent item, show the ConfirmationModal with title "Cancel Item", description "This will send a cancellation notice to the kitchen. The item will be removed from this order.", and the destructive Confirm button.

On confirm, call DELETE /api/orders/:id/items/:item_id. The endpoint marks the item in order_items as cancelled (add a is_cancelled boolean column to order_items if not already present — set it to 0 by default and 1 when cancelled). Do not hard delete the row from order_items — it must be preserved for the audit trail and receipt calculations must exclude cancelled items.

After the item is cancelled on the server, emit a KOT_SENT event with the item marked as cancelled. The kitchen display must visually indicate the cancellation clearly — show a new KOT card or update the existing one with a red strikethrough on the cancelled item and the label "CANCELLED" in red. For this sprint, emit the cancellation as a new KOT batch with a special flag in the payload indicating it is a cancellation update rather than a new order.

### Modifying an Already Sent Item

Modifying a sent item (changing quantity or variant) is treated as: cancel the old item and add a new item. The frontend handles this automatically — when the waiter increases the quantity of a sent item in the Add to List modal (as described earlier), a new unsent row is created for the additional quantity. The waiter can also explicitly tap "Cancel Item" on a sent item and then add a corrected version from the menu. There is no direct edit-in-place for sent items.

---

## Persisting Notes for Sent Items

Kitchen notes on order items can be updated even after they have been sent to the kitchen. When the waiter edits the note field for a sent item in the Add to List modal and the field loses focus, call PUT /api/orders/:id/items/:item_id with the updated notes value. This updates the notes column on the order_item row. No new KOT batch is created for a note-only update — the kitchen is not re-notified for note changes via KOT in v1. The note is simply updated in the database for reference.

---

## KOT Idempotency

The kitchen display must process each KOT event only once. The kot_event_id UUID in the KOT_SENT event payload serves as the idempotency key.

On the kitchen display frontend, maintain a Set of processed kot_event_ids in the Zustand orders store. When a KOT_SENT event arrives, check whether its kot_event_id is already in the processed set. If it is, silently discard the event without rendering a duplicate KOT card. If it is not, add it to the processed set and render the KOT card normally.

The processed set is in-memory only and does not need to be persisted. If the kitchen display restarts, it re-fetches the current day's KOT history from the server and rebuilds the displayed cards from that data, so duplicate protection only needs to cover the current session.

---

## GET /api/orders/:id — Full Order Detail

Build the GET /api/orders/:id endpoint which is called when the Add to List modal opens to load the current state of the order from the database.

This endpoint requires ACCESS_ORDERS permission. It returns a comprehensive order object containing:

The order record with all its fields including order_type, status, table_id, customer_name, customer_phone, delivery_person, token_number, tax_calc_mode_snapshot, created_by, created_at, and all cancellation and completion timestamps if set.

The table details if it is a dine-in order (table name, seat count).

The complete list of order_items for this order. Each order_item includes: the id, variant_id, item_name_snapshot, variant_name_snapshot, price_snapshot, is_taxable_snapshot, quantity, notes, kot_sent_at, and is_cancelled. For each order_item, also include the associated order_item_modifiers with modifier_name_snapshot, price_snapshot, and quantity.

The list of kot_batches for this order, each with their sent_at, delivery_status, retry_count, and the list of order_item_ids included in that batch.

This detailed response is what the Add to List modal uses to display the current state of the order and distinguish between sent and unsent items.

---

## Complete API Endpoints for This Sprint

POST /api/orders/:id/items — requires CAN_EDIT_ORDER permission. Accepts variant_id, quantity, optional notes, and optional modifiers array with modifier_id and quantity. Fetches live snapshot values from the database. Inserts into order_items and order_item_modifiers in a transaction. Returns the created order_item with its id and all snapshot values.

PUT /api/orders/:id/items/:item_id — requires CAN_EDIT_ORDER permission. Accepts quantity and/or notes. Partial update. If quantity is updated and the item has already been KOT'd, return a 400 error explaining that quantity of sent items cannot be changed directly. Only notes can be updated for sent items. Returns the updated order_item.

DELETE /api/orders/:id/items/:item_id — requires CAN_EDIT_ORDER permission. Sets is_cancelled to 1 on the order_item. Does not hard delete. Emits a cancellation KOT event. Creates audit log entry. Returns success.

POST /api/orders/:id/kot — requires CAN_SEND_KOT permission. Accepts an array of order_item_ids. Creates kot_batch and kot_batch_items rows. Updates kot_sent_at on each included order_item. Generates kot_event_id UUID. Emits KOT_SENT Socket.io event. Updates order status to IN_PROCESS if currently PENDING. Returns the created kot_batch with the full KOT payload.

GET /api/orders/:id — requires ACCESS_ORDERS permission. Returns the complete order detail as described above.

---

## Zustand Store Updates

Update the orders Zustand store from Sprint 9 to support the following:

Add a sentItems map keyed by order_id that stores the order_items fetched from the database when the Add to List modal opens. This is separate from the stagedItems map which holds unsent items from the POS menu view.

Add a processedKotEventIds Set for KOT idempotency on the kitchen display.

Add an action mergeSentAndStagedItems that takes the database order_items and produces the unified list shown in the Add to List modal.

Add an action clearStagedAndSentItems that clears both maps for a specific order_id after a successful KOT send.

---

## What the App Should Look Like After This Sprint

A waiter browses the POS menu, adds several items with variants and modifiers, and taps "Add to List (3)". The Add to List modal opens showing the 3 staged items with their details, quantities, modifier breakdowns, and note fields. The subtotal is shown at the bottom.

The waiter adjusts a quantity, adds a kitchen note to one item, and taps "Send to Kitchen". The modal shows a brief loading state while items are persisted and the KOT batch is created.

On success, the modal closes, a success toast appears, and the waiter is navigated back to the Orders grid. The table card now shows IN_PROCESS status.

On the Kitchen view (on the same or another device), a new KOT card appears in real time with the items, variants, modifiers, and the kitchen note highlighted in yellow.

Tapping the same table card again to add more items navigates back to the POS menu view. Adding new items and opening the Add to List modal now shows the previously sent items with the "Sent to Kitchen" badge and the new staged items ready to be sent as a second KOT batch.

Cancelling a sent item shows the confirmation modal. On confirm the kitchen display shows a cancellation card with the item struck through in red.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The price snapshot stored in order_items must always be fetched live from the database at the time of POST /api/orders/:id/items — never taken from the Zustand staged state or from the POS data cache. The staged state is only used for display purposes in the POS menu view. The source of truth for billing is always the snapshot stored in order_items.

KOT events must never be silently dropped. Every failure must be surfaced as a notification or toast. The retry mechanism must be implemented and the KOT_FAILURE notification must fire after 5 failed retries.

Item cancellations must use soft deletion only. Never hard delete an order_item row. The is_cancelled flag must be added to the order_items table schema — if this column was not included in the Sprint 2 schema definition, add it now via a new Drizzle migration with a default of 0.

The KOT idempotency check using kot_event_id must be implemented on the kitchen display frontend. Duplicate KOT cards from retries must never appear.

The Add to List modal must merge database state and Zustand staged state correctly. Sent items from the database are read-only except for their notes field. Unsent items from Zustand state are fully editable.

Do not build the billing screen, the HISTORY tab, or the receipt module in this sprint. Those are built in Sprints 11 and 12.
