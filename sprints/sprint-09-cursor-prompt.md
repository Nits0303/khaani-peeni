# Sprint 9 — Orders Module: Order Creation & POS-Facing Menu View
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 9. Sprints 1 through 8 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, and the complete Menu module including recipe configuration and POS data delivery are all working.

In this sprint your job is to build the Orders module — specifically the order creation flow, the POS-facing menu view that waiters use to browse the menu and stage items, and the kitchen view that Kitchen Staff see when they log in. This is the most operationally critical module in the entire application. It is the screen waiters will use dozens or hundreds of times every single day.

The Orders module has two distinct audiences: waiters and cashiers who create and manage orders, and kitchen staff who see incoming KOTs. Both audiences access the same module but see different views based on their role. This sprint builds the full order creation side and the kitchen KOT display. The KOT sending flow, the Add to List modal, and the order history tab are built in Sprint 10 and Sprint 11 respectively.

Read this entire prompt carefully before writing anything. Speed and clarity are the design principles for this module above all else.

---

## Orders Module Access Control

The Orders page is accessible to all users with the ACCESS_ORDERS permission. Based on the default permission matrix, this includes Admin, Cashier, Waiter, and Kitchen Staff. Use the ProtectedRoute component from Sprint 3 to enforce this. Users without ACCESS_ORDERS see the Access Denied screen.

Kitchen Staff see a completely different view when they access the Orders module — they are redirected to an exclusive Kitchen KOT view with no other tabs visible. This routing decision is made on the frontend based on whether the logged-in user's permissions include CAN_SEND_KOT or CAN_CREATE_ORDER. If the user has neither of these permissions but has ACCESS_ORDERS, they are a Kitchen Staff member and see only the Kitchen view. All other roles see the full Orders module with all tabs.

---

## Orders Module Layout — Non-Kitchen Staff

For Admin, Cashier, and Waiter roles, the Orders module uses a full content area layout with a left sub-navigation panel and a right content area.

The left sub-navigation panel is a fixed-width vertical list. It uses the card background color. The sub-navigation items are displayed as clickable rows. The active item has the accent color left border and lighter background fill. The items in the left panel are:

ALL — shows all tables, takeaway cards, and delivery cards together
TAKEAWAY — shows only current takeaway orders
DELIVERY — shows only current delivery orders
TABLES — shows the visual table status grid
HISTORY — shows the read-only order history log (built in Sprint 11)
KITCHEN — shows the KOT management view, visible to all non-Kitchen-Staff roles so Admin and Cashier can monitor kitchen activity

The TABLES sub-section must be hidden entirely from the left panel when the outlet type is QSR or Cloud Kitchen. Read the outlet type from the Zustand settings cache. For Dine-in outlets, TABLES is visible. For QSR and Cloud Kitchen, TABLES is hidden.

The default active sub-section when the Orders page loads is ALL.

The right content area renders the content of the selected sub-section and uses the page background color.

---

## ALL Sub-Section

The ALL sub-section shows a grid of cards representing every active order context in the restaurant. This includes:

For Dine-in outlets: two special action cards at the very beginning of the grid — a "New Takeaway" card and a "New Delivery" card. These are always shown first regardless of other content. After these two special cards, show all physical table cards.

For QSR outlets: show a "New Order" card at the beginning. No table cards. Show only active counter orders after the new order card.

For Cloud Kitchen outlets: show a "New Takeaway" card and a "New Delivery" card. No table cards.

Table cards in the ALL grid show the table name prominently in the center. Tables with no active order show a green border and "Available" in muted text below the table name. Tables with an active order show a red border, the order status badge (PENDING, IN_PROCESS, or COMPLETED) in the appropriate color, and the elapsed time since the order was created shown as a running timer below the status, formatted as mm:ss for under an hour and h:mm for over an hour. The elapsed time must update every second in real time using a client-side interval.

The "New Takeaway" and "New Delivery" action cards use a distinct styling from table cards — use the card background color with a dashed border in the accent color and the relevant icon (ShoppingBag for Takeaway, Truck for Delivery from lucide-react) centered inside along with the label below the icon.

Clicking a "New Takeaway" card opens the New Takeaway order creation flow. Clicking a "New Delivery" card opens the New Delivery order creation flow. Clicking an available table card starts a new Dine-in order for that table. Clicking an occupied table card opens the existing active order for that table.

If a table has multiple active orders, show the table card with a stacked visual effect — a slight offset shadow behind the card — and a badge showing the order count, for example "2 orders". Clicking it opens a small selection popup listing the active orders for that table so the user can choose which one to open.

### QSR Token Display

For QSR outlet type, when a new order is created at the counter, the system auto-generates a daily sequential token number. Show the token number prominently on the order card in a large font using the accent color, for example "Token #7". The token number resets to 1 every day at midnight in the outlet configured timezone. The token counter is stored in memory on the server and reset by a scheduled check. On server restart, initialize the token counter by querying the maximum token_number from today's orders.

---

## TAKEAWAY Sub-Section

The TAKEAWAY sub-section shows cards for all current active takeaway orders. Each card shows the customer name or order reference if available, the elapsed time since the order was created as a running timer, the order status badge, and the total amount if any items have been added. Cards use a red border for active orders and are clickable to open the order detail.

---

## DELIVERY Sub-Section

The DELIVERY sub-section shows cards for all current active delivery orders. Each card shows the customer name, the delivery person name, the payment status badge (PAID in green or NOT PAID in red), and the total amount. Cards are clickable to open the order detail.

---

## TABLES Sub-Section

The TABLES sub-section is a dedicated visual table status grid. It shows all active restaurant tables as cards in a grid layout.

Each table card shows the table name, the seat count in muted text, and the current status. Available tables have a green border and background tint. Tables with an active order have a red border. Tables with an order in COMPLETED status waiting for billing have an amber border to indicate billing is pending.

The elapsed time since the order started is shown on occupied tables. The running timer updates every second.

Clicking any table card in the TABLES sub-section opens the same order interaction as clicking the table in the ALL sub-section.

---

## Order Creation Flows

### Creating a Dine-in Order

When a waiter clicks an available table card in ALL or TABLES, the system immediately creates a new order in the database and navigates the waiter to the POS-facing menu view for that table.

Call POST /api/orders with order_type set to DINE_IN and table_id set to the selected table id. The order is created with status PENDING. A branch_id is included copied from the outlet_config. The tax_calc_mode_snapshot is copied from the current outlet_config tax_calc_mode value at this exact moment.

After the order is created successfully, immediately navigate to the POS-facing menu view passing the newly created order_id and the table name as context.

Emit an ORDER_CREATED Socket.io event to all connected clients using the emitToAll utility from Sprint 6. The event payload should include the order_id, order_type, table_id, and created_by.

### Creating a Takeaway Order

When the "New Takeaway" card is clicked, open a small modal before creating the order. The modal title is "New Takeaway Order". It has two optional fields:

Customer Name — TextInput, optional. Placeholder: "Customer name (optional)".
Customer Phone — TextInput, optional. Placeholder: "Phone number (optional)".

Below the fields, show a note in muted text: "You can also search for an existing customer by phone number." Add a small "Search Customer" button. If clicked, it shows a phone number input that calls GET /api/customers?search=[phone] to look up an existing customer. If found, auto-fill the name and phone fields and link the customer_id to the order.

A "Start Order" button using the accent color. Clicking it creates the order via POST /api/orders with order_type TAKEAWAY, the optional customer_name, customer_phone, and customer_id. On success, navigate to the POS-facing menu view.

A Cancel button closes the modal without creating an order.

### Creating a Delivery Order

When the "New Delivery" card is clicked, open a modal with the title "New Delivery Order". It has the following fields:

Customer Name — TextInput, required for delivery.
Customer Phone — TextInput, optional. Same customer search capability as Takeaway.
Delivery Address — TextInput, optional.
Delivery Person — TextInput, optional. Placeholder: "Delivery person name".

A "Start Order" button. Creates the order via POST /api/orders with order_type DELIVERY and all the provided fields. On success, navigate to the POS-facing menu view.

### Creating a QSR Order

For QSR outlet type, clicking "New Order" opens a minimal modal with just the optional Customer Name and Phone fields plus a "Start Order" button. The order is created with order_type TAKEAWAY and the auto-generated token number.

---

## POS-Facing Menu View

The POS-facing menu view is the full-screen interface that opens when a waiter starts or resumes an order. It replaces the main content area entirely with the sidebar remaining visible but the sub-navigation panel hidden. It has its own back button in the top left area to return to the Orders module.

At the top of the POS-facing menu view, show a header bar using the card background color. On the left of the header, show a back arrow button and the context label: "Table 5" for dine-in, "Takeaway — [Customer Name]" for takeaway, or "Delivery — [Customer Name]" for delivery. On the right of the header, show the "Add to List" button displaying the current count of staged items in parentheses, for example "Add to List (0)". This button is always visible and the count updates in real time as items are added.

The POS-facing menu view below the header is a two-panel layout.

### Left Panel — Category Navigation

The left panel shows a vertical list of all active categories from the POS data fetched from GET /api/menu/pos-data. Each category is a clickable button. The selected category is highlighted with the accent color background. Category names are in white text. The panel uses the card background color.

The first category in the list is automatically selected when the view loads.

### Right Panel — Item Grid and Search

The right panel occupies the remaining width. At the top of the right panel, show a search input with placeholder "Search menu…". The search filters items by name across all categories. The search is debounced at 300ms. When the search input has text, the category panel is visually dimmed to indicate that search is active across all categories.

Below the search input, show the items for the currently selected category in a grid layout. Items are displayed as cards in a grid. Use a responsive grid showing 3 to 4 columns depending on the available width.

### Item Card — Default State

The default state of each item card shows the item name in white text and the price or price range below it in the muted color. The card uses the card background color with a subtle border. On hover, the border brightens to the accent color.

For items with a single variant, show the price directly, for example "Rs.150".
For items with multiple variants, show the price range, for example "Rs.120 – Rs.220".

Use the currency symbol from the Zustand settings cache.

### Item Card — Expanded State

Tapping or clicking an item card expands it inline. Only one card can be expanded at a time — expanding a new card collapses the previously expanded one.

The expanded card shows the item name as a heading. Below it shows the variant selection section. Then the modifier selection section. Then an Add button.

Variant Selection: If the item has only one variant, it is auto-selected and shown as a single non-interactive label with the price. If the item has multiple variants, show them as a set of styled toggle buttons arranged horizontally. Each toggle button shows the variant name and its price. The selected variant is highlighted with the accent color background. No default selection is made for multi-variant items — the waiter must explicitly select a variant. Show a validation message in red "Please select a variant" if the waiter tries to add without selecting.

Modifier Selection: Show all active modifiers for this item below the variant selection. Each modifier is shown as a row with the modifier name and price on the left and a quantity counter on the right. The counter starts at 0 and has a plus button and a minus button. The same modifier can be selected multiple times — each press of plus increments the counter. The minus button decrements down to 0. A counter of 0 means the modifier is not selected. Free modifiers show "Free" instead of a price.

Add Button: A full-width Add button at the bottom of the expanded card using the accent color. Clicking it validates that a variant is selected, then adds the item to the staged order in Zustand client state. The Add to List button count in the header increments by 1. The card collapses back to its default state after adding. Show a brief green flash or checkmark on the card for half a second before collapsing.

The staged item in Zustand state must include: the order_id, the variant_id, the item_name from the POS data, the variant_name from the POS data, the price_snapshot which is the variant current price from POS data locked at this moment, the is_taxable_snapshot from the POS data item is_taxable flag, the selected modifiers as an array each with modifier_id, modifier_name, price_snapshot, and quantity, a quantity of 1, and an optional empty notes string.

Staged items exist only in Zustand client state at this point. They have not been saved to the database yet. They are persisted to the database only when the waiter taps Add to List which opens the Add to List modal built in Sprint 10.

### Hold Order Behavior

If a waiter is in the POS-facing menu view and navigates away by clicking the back button or clicking a different sidebar item, the current order is automatically placed on Hold. The staged Zustand state for that order is preserved in memory. The table card in the Orders grid shows a yellow rounded-square tag and a timestamp showing when the order was held, for example "Held 8 mins ago".

When the waiter navigates back to the Orders module and clicks the held table card, a modal appears: "Resume Order — This table has a pending order." with a "Resume" button and a "Start New Order" button. Clicking Resume takes the waiter back to the POS-facing menu view with the previously staged items still in the cart.

To implement the hold state, store the held order staged items in Zustand keyed by order_id. When the POS-facing menu view mounts, check if there is a held state for the current order_id and restore it.

### Search Behavior in POS Menu View

When the search input has text, the right panel shows a flat list of matching item cards from across all categories. The category panel on the left becomes dimmed but remains visible. Each search result card shows the category name in muted text above the item name so the waiter knows which category the item belongs to.

Clearing the search input restores the normal category-filtered grid view with the previously selected category re-activated.

---

## Kitchen View

When a Kitchen Staff member logs in, they are redirected exclusively to the Kitchen KOT view. There is no left sub-navigation panel, no back button, no access to any other tab. The entire content area is the Kitchen view.

For Admin, Cashier, and Waiter roles who click the KITCHEN tab in the left sub-navigation panel, they see the same Kitchen view but with their own navigation panel still visible on the left.

### Kitchen View Layout

The Kitchen view shows a header bar at the top using the card background color with the label "Kitchen Display" in the yellow color and a subtitle showing the current time updating every second in the outlet configured timezone.

Below the header, show a grid of KOT cards. Each KOT card represents one KOT batch sent by a waiter. Show cards in chronological order with the oldest received first, from left to right and top to bottom.

### KOT Card Layout

Each KOT card uses the card background color and has a colored top border indicating its age. Use the green color for KOTs received less than 5 minutes ago, the yellow color for KOTs between 5 and 15 minutes old, and the red color for KOTs older than 15 minutes. The age is calculated from the kot_batches sent_at timestamp and the top border color must update in real time.

Each KOT card shows the following information:

A header row with the KOT number on the left formatted as "KOT #N" where N is the sequential batch number for this order, and the order type badge on the right using green for Dine-in, blue for Takeaway, yellow for Delivery.

Below the header, show the table name for dine-in orders or the customer name or reference for takeaway and delivery orders in white bold text.

Below the table or customer info, show the elapsed time since the KOT was received as a running timer in the accent color, formatted as mm:ss.

A divider line.

The items list. Each item is shown as a row with the quantity on the left in the accent color, for example "x2", and the item name with variant name on the right in white text, for example "x2 Burger (Large)". Below each item, show the modifiers indented with a small dash prefix in the muted text color, for example "— Extra Cheese x1". If the item has a kitchen note, show it below the modifiers in the yellow color prefixed with "NOTE:", for example "NOTE: No onions".

A divider line at the bottom of the items list.

A footer row showing the Order ID in muted text on the left and a "Mark In Process" button on the right using the accent color. The Mark In Process button calls PUT /api/orders/:id/status with status IN_PROCESS. After the status is updated successfully, dim the Mark In Process button and replace it with an "In Process" badge in the yellow color. The card remains visible and does not disappear from the kitchen view when marked In Process.

### Kitchen View Real-Time Updates

The Kitchen view must update in real time when new KOT batches are received. Set up a Socket.io listener for the KOT_SENT event. When this event is received, add the new KOT card to the grid immediately without requiring a page reload. The new card appears at the end of the grid.

The kitchen view is loaded initially by calling GET /api/orders with a filter for today active orders and their KOT batches. Show a loading state while the initial data is being fetched.

If no KOT batches are pending for today, show a centered empty state: a chef hat or kitchen icon in the muted color with the message "No orders yet. Waiting for orders…" in muted text.

---

## API Endpoints for This Sprint

POST /api/orders — requires CAN_CREATE_ORDER permission. Accepts order_type, table_id (required for DINE_IN), customer_id (optional), customer_name (optional), customer_phone (optional), delivery_person (optional). Validates that for DINE_IN the table_id is provided and the table is active. Copies tax_calc_mode_snapshot from current outlet_config. Copies branch_id from outlet_config. For QSR, generates the daily sequential token_number by querying MAX(token_number) from today orders and adding 1 or using 1 if none exist. Inserts into orders table with status PENDING. Creates audit log entry ORDER_CREATED. Emits ORDER_CREATED Socket.io event to all clients. Returns the created order with the order_id.

GET /api/orders — requires ACCESS_ORDERS permission. Returns active orders with their current status. Accepts query parameters: status as a comma-separated list, order_type, table_id, date defaulting to today. For the Orders module initial load, this endpoint is called to populate the ALL, TAKEAWAY, DELIVERY, and TABLES views. Include the created_at timestamp so the frontend can calculate running timers. Also return the associated KOT batches for the kitchen view when requested with a include_kot_batches parameter.

PUT /api/orders/:id/status — requires CAN_MARK_ORDER_COMPLETED permission for COMPLETED status. For IN_PROCESS status, requires ACCESS_ORDERS so kitchen staff can set this. Validates the status transition is valid. Updates the status. Sets completed_at if the new status is COMPLETED. Creates audit log entry. Emits ORDER_STATUS_CHANGED Socket.io event to all clients. Returns the updated order.

---

## Real-Time Updates for the Orders Grid

Set up Socket.io listeners on the frontend for the following events:

ORDER_CREATED — when a new order is created possibly by another device on the LAN, update the relevant table card or add a new takeaway or delivery card to the grid.

ORDER_STATUS_CHANGED — when an order status changes, update the status badge and visual treatment on the relevant card.

RECEIPT_GENERATED — when a bill is generated for an order, built in Sprint 12, update the table card back to available with a green border.

These listeners must be active whenever the Orders module is mounted and must clean up on unmount.

---

## Zustand Order State

Create a dedicated orders Zustand store. This store manages:

The current active order being worked on including the order_id, order_type, and table information.

A staged items map keyed by order_id. Each entry is an array of staged item objects.

A held orders map keyed by order_id storing the timestamp when the hold was placed.

Actions: setActiveOrder, addStagedItem, removeStagedItem, updateStagedItemQuantity, updateStagedItemNote, clearStagedItems, holdOrder, resumeOrder.

---

## Outlet Type Adaptive Rendering

Throughout this sprint, all rendering decisions that depend on outlet type must read from the Zustand settings cache. Never hardcode outlet type strings in rendering conditions. The specific adaptations are: TABLES sub-section hidden for QSR and Cloud Kitchen, table cards hidden from ALL grid for QSR and Cloud Kitchen, token number shown on QSR order cards, and New Order button shown for QSR instead of New Takeaway.

---

## What the App Should Look Like After This Sprint

When a Waiter logs in and navigates to the Orders module, they see the ALL sub-section with the appropriate cards for the outlet type. Available tables show with green borders and occupied tables show with red borders and running timers.

Clicking an available table opens the order creation API call and immediately navigates to the POS-facing menu view. The menu loads instantly from the cached POS data endpoint. Categories are shown in the left panel. Clicking a category shows its items in the right grid.

Tapping an item expands it showing variant selection and modifier counters. Selecting a variant and clicking Add stages the item in Zustand state and increments the Add to List counter. Multiple items can be staged this way.

Navigating away from the POS menu view holds the order. Returning to the Orders module shows the yellow Hold tag on the table card. Clicking it prompts to resume or start new. Resuming restores the staged items.

Kitchen Staff login redirects directly to the Kitchen view showing the KOT card grid. The timer colors on KOT cards update in real time based on age. Clicking Mark In Process updates the card state.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

Staged items in the POS-facing menu view are Zustand client state only. They must not be saved to the database until the Add to List modal confirms them in Sprint 10.

The price_snapshot for a staged item must be captured at the exact moment the waiter taps Add on the item card using the variant price from the POS data at that instant.

The outlet type adaptive behavior must read from the Zustand settings cache at all times.

The Kitchen view must be exclusive for Kitchen Staff with no other navigation visible. For other roles who click the KITCHEN tab, the full navigation panel remains visible.

All Socket.io event listeners set up in this sprint must clean up on component unmount.

The running timers for elapsed time on table cards and KOT card age must use a single shared interval at the Orders module level rather than individual intervals per card to prevent performance issues.

Do not build the Add to List modal, the KOT sending flow, the HISTORY tab, or the billing screen in this sprint. Those are built in Sprints 10, 11, and 12 respectively.
