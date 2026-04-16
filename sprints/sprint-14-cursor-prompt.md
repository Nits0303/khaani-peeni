# Sprint 14 — Stock Module
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 14. Sprints 1 through 13 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, complete Orders module, complete billing flow with receipt generation and stock deduction trigger, and the complete Receipts module with versioning and void are all working.

In this sprint your job is to build the complete Stock module. The stock deduction trigger was already wired into the billing flow in Sprint 12 — it runs automatically when a receipt is generated. The recipe and modifier ingredient mapping was built in Sprint 8. What this sprint builds is everything the staff interacts with directly: the Live Stock view, the inward stock entry flow, the wastage logging interface, threshold management, the admin notification wiring for all stock events, and the stock reversal logic completion that was referenced in Sprint 13.

After this sprint, the Stock module is fully operational. Kitchen staff can log wastage, admins can add inward stock and manage thresholds, and the live stock view gives a real-time picture of every ingredient's current level.

Read this entire prompt carefully before writing anything. The stock module has important rules about deduction idempotency, negative stock handling, and the recipe-in-recipe cascade that must all be implemented precisely.

---

## Stock Module Access Control

The Stock page is accessible to users with the ACCESS_STOCK permission. Based on the default permission matrix only Admin has this permission by default. However, Kitchen Staff with the CAN_LOG_WASTAGE permission need to access the wastage interface — this is handled by giving Kitchen Staff a limited view of the Stock module scoped only to wastage logging. Enforce this as follows:

Users with ACCESS_STOCK see the full Stock module with both the Live Stock view and the Stock Ledger wastage interface, plus all admin actions.

Users with only CAN_LOG_WASTAGE but without ACCESS_STOCK see only the wastage logging interface when they navigate to the Stock page. The Stock page must appear in their sidebar only if they have at least one of these two permissions. Show the Stock sidebar icon for any user with ACCESS_STOCK or CAN_LOG_WASTAGE. Users with neither permission do not see the Stock icon in the sidebar and cannot access the page.

Use the ProtectedRoute component from Sprint 3. If the user has neither permission, show the Access Denied screen.

---

## Stock Module Page Layout

The Stock module uses a two-tab layout at the top of the content area. The two tabs are Live Stock and Stock Ledger. The Live Stock tab is the default.

For users with only CAN_LOG_WASTAGE, show only the Stock Ledger tab and hide the Live Stock tab entirely. Navigate them directly to the Stock Ledger tab when they open the Stock page.

For users with ACCESS_STOCK, show both tabs with Live Stock as the default.

---

## Live Stock Tab

The Live Stock tab is the primary view for Admin to monitor the current state of all ingredients.

### Top Controls

At the top of the Live Stock tab, show the following controls in a horizontal row:

A search input with placeholder "Search ingredients…" that filters the ingredient list client-side by name. The ingredient list is loaded once on mount and filtered in memory. Debounce the search at 300ms.

An Add Ingredient button using the accent color on the right side. Clicking it opens the Add Ingredient modal described below.

A filter toggle button labeled "Show Inactive" that when activated includes soft-disabled ingredients in the list. By default only active ingredients are shown.

### Ingredient List Table

Display all active ingredients (and inactive ones when Show Inactive is toggled on) as rows in a table. The table has the following columns:

Ingredient Name — the ingredient name in white primary text. For inactive ingredients, show the name in muted text with a "(Inactive)" label appended.

Unit — the unit of measurement. Apply the display conversion logic here: if the unit is grams and current_stock is 1000 or more, display in kg. If the unit is ml and current_stock is 1000 or more, display in litres. Otherwise display in the base unit. Apply this conversion only for display — always store and calculate in the base unit (grams or ml).

Current Stock — the current_stock value with the display unit applied. Color-code this value: white text if stock is above the low_stock_threshold, amber/yellow color if stock is at or below the threshold but above zero, and red color if stock is zero or negative.

Low Stock Threshold — the low_stock_threshold value with the display unit. Show it as an inline editable field for Admin and Kitchen Staff. The threshold field is an inline NumberInput that auto-saves on blur with the same 500ms debounce and Saving/Saved feedback pattern established in Sprint 7 for the Menu module.

Status — a derived status badge. Show OK in a green badge if current_stock is above the threshold. Show LOW in an amber badge if current_stock is at or below the threshold but above zero. Show CRITICAL in a red badge if current_stock is zero or negative.

Last Updated — the created_at of the most recent stock_ledger entry for this ingredient. Show as a relative time label like "2 hours ago" or "Yesterday at 14:30". If no ledger entry exists for the ingredient, show "Never" in muted text.

Actions — two icon buttons. An Add Stock button (plus icon) that opens the inward stock entry modal for this ingredient. A View History button (clock icon) that opens the stock history panel for this ingredient.

Sort the table by Status first (CRITICAL at top, then LOW, then OK) and within each status group sort alphabetically by name. This ensures the most urgent ingredients are always visible at the top without scrolling.

### Add Ingredient Modal

When the Add Ingredient button is clicked, open a modal with the title "Add New Ingredient". The modal contains the following fields:

Ingredient Name — TextInput, required. Validate uniqueness — call a check endpoint or validate against the currently loaded ingredient list. Show a real-time uniqueness indicator.

Unit — SelectInput, required. Options: grams, ml, pcs, kg, litre. Show a helper note below the select: "Choose the base unit. The system will automatically display in larger units (kg, litres) when quantities are large."

Initial Stock — NumberInput, optional, default 0. The starting quantity in the selected unit. Must be zero or positive.

Low Stock Threshold — NumberInput, optional, default 0. The quantity below which an alert is triggered. Must be zero or positive.

A Create button using the accent color. On submit, call POST /api/stock/ingredients. On success, add the ingredient to the list, select it (or scroll to it), and show a success toast: "Ingredient added successfully."

### Edit Ingredient

Each ingredient row supports inline editing of the threshold value as described above. For the ingredient name and unit, provide an Edit button that opens an Edit Ingredient modal pre-filled with current values. The unit field in edit mode shows a warning: "Changing the unit does not convert existing stock quantities. All existing ledger entries and recipes use the original unit." This warns admins against casually changing units.

Call PUT /api/stock/ingredients/:id on save. Create an audit log entry for the change.

### Inward Stock Entry Modal

When the Add Stock button is clicked on an ingredient row, open a modal with the title "Add Stock — [Ingredient Name]". The modal contains:

A read-only display of the current stock: "Current Stock: [value] [unit]" in the muted color.

Quantity to Add — NumberInput, required. Must be greater than zero. Show the unit label beside the input.

Notes — TextInput, optional. Placeholder: "e.g. New delivery from supplier, weekly restock."

An Add Stock button using the accent color.

On submit, call POST /api/stock/ingredients/:id/inward. On success, update the ingredient row's current stock value immediately in the UI without a full page reload. Show a success toast: "Stock added successfully. New stock: [new value] [unit]."

### Recipe-in-Recipe Deduction at Inward Stock Entry

When stock is added for an internal item (a menu item with show_in_menu = 0 that has its own recipe), the system must deduct the raw ingredient quantities used to produce the internal item. This is the recipe-in-recipe cascade.

On the server side, when POST /api/stock/ingredients/:id/inward is called, check whether this ingredient corresponds to an internal menu item. An ingredient corresponds to an internal menu item when there is a menu item with show_in_menu = 0 and the item's name matches the ingredient name, or more precisely when there is a recipe_ingredients entry linking this ingredient to a variant of an internal item.

If no such link exists, just add the stock normally with an INWARD stock_ledger entry.

If such a link exists, this inward entry represents production of the internal item. Deduct the raw ingredients used in the internal item's recipe proportional to the quantity being added. For example, if adding 1000g of "Pizza Dough" (an internal item) and the Pizza Dough recipe calls for 600g of flour, 300g of water, and 100g of yeast per 1000g batch, then adding 1000g of Pizza Dough should deduct those ingredient quantities from flour, water, and yeast stock.

Create INWARD stock_ledger entries for the internal item ingredient being added and DEDUCTION stock_ledger entries for each raw ingredient consumed in the production. After deductions, check low stock thresholds for all affected ingredients and emit LOW_STOCK_ALERT events as needed.

Show a summary in the success toast when recipe-in-recipe deduction occurs: "Stock added. Raw ingredients deducted for production: [flour: -600g, water: -300g, yeast: -100g]."

### Stock History Panel

When the View History button is clicked on an ingredient row, open a panel or modal showing the complete stock_ledger history for that ingredient. The panel title is "Stock History — [Ingredient Name]".

The history is shown as a chronological list with the most recent entry first. Each entry shows:

The entry_type as a badge: INWARD in green, DEDUCTION in red, WASTAGE in amber, ADJUSTMENT in blue.

The quantity_change with a plus sign for positive values and the value in green, and a minus sign for negative values with the value in red. Show with the display unit conversion applied.

The stock_before and stock_after values in muted text: "[before] → [after]".

The reference: if reference_type is ORDER, show "Order #[reference_id]". If WASTAGE_LOG, show "Wastage entry". If MANUAL, show "Manual adjustment".

The performed_by staff name and the created_at timestamp.

Any notes entered with the entry.

Paginate the history at 20 entries per page. Show a loading state while fetching. Show the empty state if no ledger entries exist.

---

## Stock Ledger Tab — Wastage Interface

The Stock Ledger tab serves two purposes: it is the wastage logging interface for Kitchen Staff, and it shows the full filterable stock ledger for Admin.

### Wastage Logging Section

Show this section at the top of the Stock Ledger tab for all users who can access the tab.

The wastage logging section has the heading "Log Wastage" in the yellow color.

The flow is:

An ingredient search input with placeholder "Search ingredient to log wastage…". As the user types, show a filtered dropdown of matching ingredient names. The ingredient list is fetched from GET /api/stock/ingredients. Typing at least 2 characters triggers the search. Show the ingredient name and current stock below the name in muted text in each dropdown result.

When an ingredient is selected from the dropdown, the search input is replaced by the selected ingredient name displayed as a tag with an X to deselect. Show the current stock of the selected ingredient below the tag in muted text.

Quantity Wasted — NumberInput, required. Must be greater than zero. Show the unit label beside the input.

Reason — SelectInput, required. Options with their labels:
- Dropped — "Ingredient physically dropped or spilled"
- Expired — "Item past its usable date"
- Burnt — "Overcooked or burnt during preparation"
- Customer Return — "Item returned by customer and cannot be reused"

A Submit Wastage button using the red color (since this is a destructive stock action). Disabled until all fields are valid.

On submit, call POST /api/stock/wastage. On success, clear the form, show a success toast: "Wastage logged successfully.", and emit a WASTAGE_LOGGED Socket.io event to all clients using emitToAll. This event triggers a WASTAGE_LOGGED notification in the notification bell for Admin as defined in Sprint 6.

After the wastage is logged, check if the ingredient's current_stock has fallen below its low_stock_threshold. If so, emit a LOW_STOCK_ALERT event and create the corresponding notification.

### Full Stock Ledger Section (Admin Only)

Below the wastage logging section, show the full stock ledger table for users with ACCESS_STOCK permission. For users with only CAN_LOG_WASTAGE, hide this section entirely.

The full ledger section has the heading "Stock History" in the yellow color.

Show filter controls above the ledger table:

An ingredient selector dropdown that filters the ledger to show entries for a specific ingredient. Default is All Ingredients.

An entry type filter with checkboxes: INWARD, DEDUCTION, WASTAGE, ADJUSTMENT. All checked by default.

A date range filter with presets Today, Last 7 Days, This Month. A Custom option opens date pickers. Maximum 31 days for standard date queries.

The ledger table shows all stock_ledger entries matching the filters with the following columns: Timestamp, Ingredient Name, Entry Type badge, Quantity Change (colored green for positive, red for negative), Stock Before and After, Reference, Performed By, Notes.

Server-side pagination at 25 entries per page. Use the idx_stock_ledger_ingredient index for performance.

---

## API Endpoints for This Sprint

GET /api/stock/ingredients — requires ACCESS_STOCK permission (or CAN_LOG_WASTAGE for the ingredient search in wastage logging). Returns all active ingredients with their current_stock, unit, low_stock_threshold, and the last_updated timestamp from the most recent stock_ledger entry. Accepts query parameters: active_only (boolean, default true), search (string for wastage logging ingredient search).

POST /api/stock/ingredients — requires CAN_ADD_STOCK permission. Accepts name, unit, initial_stock (default 0), low_stock_threshold (default 0). Validates name uniqueness. Creates ingredient row. If initial_stock is greater than zero, creates an INWARD stock_ledger entry. Creates audit log entry. Returns the created ingredient.

PUT /api/stock/ingredients/:id — requires CAN_ADD_STOCK permission for full edit. Requires either CAN_ADD_STOCK or ACCESS_STOCK for threshold-only updates. Accepts name, unit, low_stock_threshold, is_active. For threshold updates only, the permission check allows Kitchen Staff with ACCESS_STOCK to update just the threshold. Creates audit log entry for any meaningful change. Returns the updated ingredient.

POST /api/stock/ingredients/:id/inward — requires CAN_ADD_STOCK permission. Accepts quantity (must be greater than zero) and optional notes. In a single transaction: update current_stock by adding quantity, insert INWARD stock_ledger entry with stock_before and stock_after snapshots, check for recipe-in-recipe cascade and apply if applicable. After the transaction, check low_stock_threshold. Returns the updated ingredient with the new current_stock value.

POST /api/stock/wastage — requires CAN_LOG_WASTAGE permission. Accepts ingredient_id, quantity (must be greater than zero), and reason. In a single transaction: validate ingredient exists and is active, insert into wastage_log table, update ingredient current_stock by subtracting quantity (allow negative), insert WASTAGE stock_ledger entry with stock_before and stock_after snapshots, performed_by from JWT, reference_type as WASTAGE_LOG, reference_id as the new wastage_log id. After the transaction, check low_stock_threshold and emit LOW_STOCK_ALERT if breached. Emit WASTAGE_LOGGED Socket.io event. Creates audit log entry. Returns the updated ingredient and the wastage_log entry.

GET /api/stock/ledger — requires ACCESS_STOCK permission. Accepts query parameters: ingredient_id, entry_type (comma-separated list), date_from, date_to, page (default 1), limit (default 25). Returns paginated stock_ledger entries joined with ingredient names and performed_by user names. Uses idx_stock_ledger_ingredient index.

GET /api/stock/alerts — requires ACCESS_STOCK permission. Returns all ingredients where current_stock is less than or equal to low_stock_threshold. This is the endpoint the notification system uses to populate the initial alert list when the app loads. Returns ingredient_id, name, unit, current_stock, and low_stock_threshold for each alert ingredient.

---

## Completing the Stock Deduction Wiring from Sprint 12

Sprint 12 built the stock deduction trigger and emitted the LOW_STOCK_ALERT and STOCK_DEDUCTED events. Now that the Stock module frontend exists, complete the wiring:

Set up a Socket.io listener in the Stock module frontend for the STOCK_DEDUCTED event. When received, if the Stock module is currently open, refresh the ingredient list or update the affected ingredient's current_stock value reactively without a full page reload.

Set up a listener for the LOW_STOCK_ALERT event. When received, update the status badge of the affected ingredient in the Live Stock view from OK to LOW or CRITICAL as appropriate.

Set up a listener for the WASTAGE_LOGGED event. When received, update the affected ingredient's current_stock value in the Live Stock view reactively.

All three listeners must be active only when the Stock module is mounted and must clean up on unmount.

---

## Admin Notification System Completion

Sprint 6 defined the notification types and the notification bell infrastructure. This sprint completes the notification wiring for all stock-related notification types.

WASTAGE_LOGGED notifications are emitted by POST /api/stock/wastage. The server calls emitToUser for Admin users (look up all connected sockets for users with CAN_ADD_STOCK permission and emit to them). The notification message template is: "[Staff Name] logged wastage: [quantity] [unit] of [Ingredient Name] ([reason])."

LOW_STOCK_ALERT notifications are emitted after any stock deduction (from billing in Sprint 12), after any wastage entry, and after any inward stock entry that triggers a recipe-in-recipe deduction on other ingredients. The notification message template is: "[Ingredient Name] is running low — [current stock] [unit] remaining (threshold: [threshold] [unit])."

CANCELLATION_STOCK_REVERSAL notifications are emitted when an order cancellation triggers a stock reversal. Since order cancellation (Sprint 11) happens before billing, no stock has been deducted at cancellation time in the current flow. Add a code comment noting this. The CANCELLATION_STOCK_REVERSAL notification will be relevant in a future version when pre-billing stock reservation is implemented.

STOCK_INCONSISTENCY notifications are emitted when stock goes negative after a wastage entry or after a receipt reopen reversal (Sprint 13). The notification message is: "Stock inconsistency detected for [Ingredient Name]. Current stock is [value] [unit]. Manual review may be required."

All stock notification events must use emitToUser targeting users with CAN_ADD_STOCK permission (Admin by default). Use the server-side utility from Sprint 6 — either emitToRole for the Admin role or emitToUser for each connected Admin socket.

---

## Deduction Idempotency Completion

Sprint 10 described KOT idempotency using a kot_event_id. Stock deduction also needs idempotency to prevent double deductions during offline sync scenarios.

Each stock deduction event triggered by billing must carry a unique deduction_event_id that is the receipt_id converted to a string prefixed with "deduction-". On the server, before processing a stock deduction batch, check whether a stock_ledger entry with reference_type = ORDER and reference_id = order_id already exists. If it does, skip the entire deduction for that order and log a warning. This prevents the deduction from running twice if the billing endpoint is called twice for the same order (which should not happen due to the UNIQUE constraint on receipts.order_id, but is an extra safety net).

---

## Negative Stock Handling

The system allows stock to go negative. This is intentional and must never be blocked. Reasons this can happen include: wastage logging that exceeds current stock, a receipt reopen that reverses a deduction when the ingredient has since been further consumed, or a new order billing when stock was already at zero.

When stock goes negative after any operation, perform these actions:

Allow the operation to complete normally.

Update the ingredient current_stock to the negative value.

Insert the stock_ledger entry with the correct stock_before and stock_after (which will be negative for stock_after).

Update the ingredient status to CRITICAL in the Live Stock view.

Emit a STOCK_INCONSISTENCY notification to Admin.

Never show an error to the user performing the operation. The operation succeeds regardless of whether stock goes negative.

---

## What the App Should Look Like After This Sprint

When the Admin navigates to the Stock page via the sidebar, they see the Live Stock tab showing all ingredients in the sorted order (CRITICAL first, then LOW, then OK). Each ingredient shows its current stock with the appropriate color coding, the threshold as an inline editable field, the status badge, and the last updated timestamp.

Clicking the Add Ingredient button opens the modal. Creating an ingredient with an initial stock creates both the ingredient row and an INWARD ledger entry. The new ingredient appears in the list immediately.

Clicking Add Stock on any ingredient opens the inward stock entry modal. Entering a quantity and saving updates the current stock in the table immediately and shows the success toast. If the ingredient is an internal menu item with a recipe, the raw ingredients are deducted and the toast shows the deduction summary.

Clicking View History on any ingredient opens the history panel showing all ledger entries for that ingredient with colored entry type badges and before/after values.

Switching to the Stock Ledger tab shows the wastage logging form at the top and the full ledger table below for Admin. Searching for an ingredient in the wastage form shows a filtered dropdown. Selecting an ingredient, entering a quantity and reason, and submitting logs the wastage. The Live Stock tab updates reactively if open. A WASTAGE_LOGGED notification appears in the notification bell for Admin.

When Kitchen Staff logs in and navigates to Stock, they see only the Stock Ledger tab with only the wastage logging form. The live stock table and the full ledger history are hidden. They can log wastage but cannot view stock levels or add inward stock.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The display unit conversion (grams to kg when above 1000g, ml to litres when above 1000ml) is purely a UI display transformation. All calculations, storage, API payloads, and stock_ledger entries always use the base unit. Only convert for display in the table, in the history panel, in the wastage form, and in notification messages.

The threshold inline edit in the Live Stock table must use the same auto-save on blur with 500ms debounce and Saving/Saved feedback established in Sprint 7 for the Menu module. Do not build a separate save button for threshold edits.

The recipe-in-recipe deduction at inward stock entry is a server-side operation only. The frontend just calls POST /api/stock/ingredients/:id/inward and the server handles the cascade. The only thing the frontend needs to do differently is display the extended success toast when the response includes deducted raw ingredients.

All stock operations that modify current_stock must use a database transaction that includes both the current_stock update on the ingredients table and the stock_ledger insert. These two operations must always succeed or fail together. Partial updates where current_stock changes but no ledger entry is created are not allowed.

The WASTAGE_LOGGED Socket.io event must be emitted by the server after the wastage database transaction commits, not before. Never emit events for operations that have not yet been committed to the database.

Do not build the Analytics module or the Customers module in this sprint. Those are built in Sprints 15 and 17 respectively.
