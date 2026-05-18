# Sprint 29 — Multi-Kitchen Routing System: Complete Rebuild
## Cursor-Ready Prompt

---

You are working on the khaani-peeni Restaurant POS desktop application. Sprints 1 through 28 are complete. Sprint 28 introduced a multi-kitchen routing system with SINGULAR, FLOOR_LOCKED, and UNIVERSAL modes. This sprint completely replaces that implementation with a new, more flexible architecture. Sprint 28's kitchen routing logic, database tables, and UI are being torn out and rebuilt from scratch. Everything else from Sprints 1 through 27 remains completely untouched.

Read everything completely before touching a single file. Every decision is finalized and described precisely below with examples wherever needed.

---

## Part 0 — What to Remove from Sprint 28

Before building anything new, cleanly remove the following from Sprint 28:

- Drop the `branch_kitchen_config` table entirely.
- Drop the `kitchens` table entirely.
- Remove `kitchen_id` column from the `items` table.
- Remove `kitchen_id` column from the `users` table.
- Remove `kitchen_id` column from the `kot_batches` table.
- Remove `deactivated_with_kitchen` column from the `items` table.
- Remove all API endpoints under `/api/kitchens/*`.
- Remove the `PUT /api/kitchens/config` endpoint.
- Remove the `PUT /api/menu/items/bulk-kitchen` endpoint.
- Remove the `GET /api/orders/kot-batches` endpoint.
- Remove the `CAN_MANAGE_KITCHENS` permission flag from all role seeding and role_permissions rows across all branches.
- Remove the Kitchen Management section from the Business Configuration UI in Restaurant Settings.
- Remove all kitchen assignment fields from the Menu module item cards.
- Remove the kitchen filter dropdown from Staff Management.
- Remove the existing Kitchen Display tab content and replace it entirely as described in this prompt.
- Remove all Sprint 28 Socket.io event handlers related to kitchens.

After cleanup the app must still run fully. All orders, billing, KOT sending (reverting to v1 single-kitchen behavior), receipts, and all Sprint 1 through 27 features must work without errors before building anything new.

---

## Part 1 — New Architecture Overview

The new multi-kitchen system follows a strict two-level hierarchy called the Routing Tree.

```
ROUTING MODE
│
├── SINGULAR
│     One kitchen receives all KOTs. No routing logic.
│     Existing v1 behavior preserved exactly.
│
└── MULTIPLE
      ├── MENU MODE
      │     Items are assigned to kitchens or Station Groups.
      │     No floor restrictions — any table on any floor
      │     can send KOTs to any kitchen.
      │     Station Groups allow multiple kitchens to share
      │     the same items with load balancing.
      │
      └── FLOOR MODE
            Kitchens are locked to floors.
            Tables on a floor send KOTs to kitchens on that floor.
            Multiple kitchens per floor supported.
            Station Groups supported within a floor.
            Cross-floor drag-and-drop available in Kitchen Display
            for manual override (e.g. oven broken scenario).
```

This architecture covers every real-world restaurant scenario:

- Single kitchen multiple floors → SINGULAR
- Multiple kitchens different items one floor → MULTIPLE + MENU MODE
- Multiple kitchens same items one floor → MULTIPLE + MENU MODE + Station Group
- Independent floors with own kitchens → MULTIPLE + FLOOR MODE
- Any floor sends to any kitchen → MULTIPLE + MENU MODE
- Multiple kitchens same items single floor → MULTIPLE + MENU MODE + Station Group
- One floor mapping within floor only → MULTIPLE + FLOOR MODE

---

## Part 2 — Database Schema

Create a new Drizzle migration file (next in sequence). This migration drops all Sprint 28 kitchen tables and creates the new ones below.

### Table: kitchen_config

One row per branch. Stores the branch-level routing mode. Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` as TEXT NOT NULL UNIQUE referencing branches.id, `routing_mode` as TEXT NOT NULL DEFAULT 'SINGULAR' — one of SINGULAR, MENU, FLOOR, `updated_at`.

### Table: kitchens

Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` as TEXT NOT NULL referencing branches.id, `name` as TEXT NOT NULL, `floor_id` as INTEGER NOT NULL referencing floors.id — floor assignment is mandatory for every kitchen without exception, `is_main` as INTEGER DEFAULT 0 — only the auto-created Main Kitchen per branch has this set to 1, `is_active` as INTEGER DEFAULT 1, `fallback_kitchen_id` as INTEGER NULLABLE referencing kitchens.id — the kitchen to redirect KOTs to when this kitchen is inactive, `deactivated_by_mode_switch` as INTEGER DEFAULT 0 — set to 1 when auto-deactivated during switch to SINGULAR, `created_at`, `updated_at`.

Add UNIQUE constraint on `(branch_id, name)`.
Add index `idx_kitchens_branch` on `(branch_id, is_active)`.
Add index `idx_kitchens_floor` on `(floor_id)`.

### Table: station_groups

A Station Group is a named collection of kitchens that can all produce the same items. Items assigned to a Station Group are routed to one of the group's kitchens based on the group's routing strategy. Station Groups are supported in both MENU MODE and FLOOR MODE. Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` as TEXT NOT NULL referencing branches.id, `name` as TEXT NOT NULL, `routing_strategy` as TEXT NOT NULL DEFAULT 'MANUAL' — one of ROUND_ROBIN, LEAST_LOADED, MANUAL, `round_robin_last_kitchen_id` as INTEGER NULLABLE referencing kitchens.id — tracks which kitchen received the last KOT in Round Robin, persisted in DB to survive app restarts, `is_active` as INTEGER DEFAULT 1, `created_at`, `updated_at`.

Add UNIQUE constraint on `(branch_id, name)`.
Add index `idx_station_groups_branch` on `(branch_id, is_active)`.

### Table: station_group_members

Maps kitchens to station groups. Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `group_id` as INTEGER NOT NULL referencing station_groups.id ON DELETE CASCADE, `kitchen_id` as INTEGER NOT NULL referencing kitchens.id, `sort_order` as INTEGER DEFAULT 0 — used for Round Robin ordering.

Add UNIQUE constraint on `(group_id, kitchen_id)`.
Add index `idx_sgm_group` on `(group_id)`.
Add index `idx_sgm_kitchen` on `(kitchen_id)`.

### Modify: items table

Add column `kitchen_id` as INTEGER NULLABLE referencing kitchens.id. Add column `station_group_id` as INTEGER NULLABLE referencing station_groups.id. Add column `deactivated_with_kitchen` as INTEGER DEFAULT 0. These three columns replace the single `kitchen_id` from Sprint 28. An item can be assigned to either a kitchen OR a station group, never both simultaneously. Enforce this at the API layer: if `kitchen_id` is set then `station_group_id` must be NULL and vice versa.

### Modify: users table

Add column `kitchen_id` as INTEGER NULLABLE referencing kitchens.id. Only relevant for Kitchen Staff role users.

### Modify: kot_batches table

Add column `kitchen_id` as INTEGER NOT NULL referencing kitchens.id — set at creation time, never changed after. Add column `original_kitchen_id` as INTEGER NULLABLE referencing kitchens.id — stores the original kitchen before any drag-and-drop redistribution, NULL if never redistributed.

### Modify: kot_batch_items table

Add column `current_kitchen_id` as INTEGER NULLABLE referencing kitchens.id — when an item is dragged from one kitchen to another in the Kitchen Display, this column is updated to reflect the new kitchen. NULL means the item is still in its original batch kitchen. This allows individual item redistribution without creating new batches.

### Table: kot_item_redistributions

Audit trail of every drag-and-drop redistribution in the Kitchen Display. Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `kot_batch_item_id` as INTEGER NOT NULL referencing kot_batch_items.id, `from_kitchen_id` as INTEGER NOT NULL referencing kitchens.id, `to_kitchen_id` as INTEGER NOT NULL referencing kitchens.id, `redistributed_by` as INTEGER NOT NULL referencing users.id, `redistributed_at` as TEXT NOT NULL, `branch_id` as TEXT NOT NULL referencing branches.id.

Add index `idx_redistributions_batch_item` on `(kot_batch_item_id)`.

### Migration Seed for Existing Data

For each existing branch: insert one `kitchen_config` row with `routing_mode = 'SINGULAR'`. Insert one `kitchens` row with `name = 'Main Kitchen'`, `is_main = 1`, `is_active = 1`, `floor_id = the Main Floor id for that branch` (fetch from the floors table where the branch's default floor was created in Sprint 21 migration). Update all existing `kot_batches` for that branch to set `kitchen_id = Main Kitchen id`. Update all existing Kitchen Staff users for that branch to set `kitchen_id = Main Kitchen id`.

---

## Part 3 — New Permission Flag

Add `CAN_MANAGE_KITCHENS` permission flag. Granted to Admin and Manager. Not granted to Waiter, Cashier, Kitchen Staff. Seed for all existing branches and all new branch creation via Sprint 22 BMS.

Add `CAN_REDISTRIBUTE_KOT` permission flag. Granted to Admin and Manager only. This controls drag-and-drop in the Kitchen Display. Kitchen Staff never has this permission. Seed for all existing branches.

---

## Part 4 — Kitchen Management UI in Business Configuration

Add a "Kitchen Management" section at the bottom of Business Configuration in Restaurant Settings. Accessible to users with `CAN_MANAGE_KITCHENS` only.

### 4.1 Routing Mode Selector

Three large selectable cards at the top of the section:

**Singular card** — "One kitchen handles all KOTs. No routing needed. Best for small restaurants."

**Menu Mode card** — "Multiple kitchens. Items are assigned to specific kitchens or station groups. Tables on any floor can send to any kitchen. No floor restrictions."

**Floor Mode card** — "Multiple kitchens locked to floors. Tables on a floor send KOTs to kitchens on that floor. Manual cross-floor redistribution available in the Kitchen Display."

Active mode highlighted with accent color border (`#E87C6C`).

When admin changes mode, check for active orders first. If any PENDING, IN_PROCESS, or COMPLETED orders exist, block the switch and show: "There are [N] ongoing orders. Mode switching requires all orders to be resolved. Would you like to cancel all ongoing orders and proceed? Cancelled orders will be soft-cancelled with reason 'Kitchen mode switched by admin' and will remain in order history." Two buttons: "Cancel All Orders and Switch" and "Keep Orders Active." If admin proceeds, soft-cancel all active orders in a single transaction then execute the mode switch.

Show ConfirmationModal for the mode switch itself with context-specific messages:

- TO SINGULAR: "Switching to Singular mode will deactivate all non-main kitchens. Choose what happens to their items: [Redirect to Main Kitchen] or [Disable items along with kitchens]."
- FROM SINGULAR to MENU or FLOOR: "Kitchens that were auto-deactivated when switching to Singular will be reactivated automatically."
- BETWEEN MENU and FLOOR: "This changes how KOT routing works. Existing item assignments are preserved."

On switching TO SINGULAR with Redirect option: auto-deactivate all non-main kitchens, set `deactivated_by_mode_switch = 1`, set `fallback_kitchen_id = Main Kitchen id` for each. On switching TO SINGULAR with Disable option: auto-deactivate all non-main kitchens, set `deactivated_by_mode_switch = 1`, set `items.is_active = 0` and `items.deactivated_with_kitchen = 1` for all items assigned to those kitchens.

On switching FROM SINGULAR: reactivate all kitchens where `deactivated_by_mode_switch = 1`, reset flag to 0, clear `fallback_kitchen_id`, restore items where `deactivated_with_kitchen = 1`.

After any switch away from SINGULAR, if active items have `kitchen_id = NULL` AND `station_group_id = NULL`, show persistent yellow warning banner: "Warning: [N] menu items have no kitchen assigned. KOTs will be blocked until all items are assigned."

### 4.2 Kitchen Cards

Show all kitchens for the active branch as cards. Each card shows kitchen name, floor badge (always shown since floor is mandatory), assigned staff count, active/inactive status badge, and a three-dot menu.

In SINGULAR mode, new kitchens can be created but are automatically saved as inactive. Show label "Inactive — will activate on mode switch" on such cards.

In FLOOR MODE, show a warning notice if any floor exists with no kitchen assigned: "The following floors have no kitchen: [floor names]. Tables on these floors will have KOTs blocked."

**Three-dot menu per kitchen:**

Edit — opens Edit Kitchen modal. Fields: Name (required), Floor (SelectInput showing only existing floors from the floors table for this branch — never allow free text, only existing floors). Calls `PUT /api/kitchens/:id`.

Assign Staff — opens Assign Staff modal showing all active Kitchen Staff role users in the branch. Each user shows their name and current kitchen assignment. Admin selects users. A user can only be in one kitchen. Assigning to a new kitchen removes them from their previous one with a warning shown. Calls `POST /api/kitchens/:id/assign-staff`.

Deactivate — opens Deactivation Modal (described in 4.3). Hidden for Main Kitchen (`is_main = 1`).

Reactivate — shown only for inactive kitchens. Confirmation modal then restores kitchen and any items disabled with it. Calls `PUT /api/kitchens/:id/reactivate`.

Delete — available only if zero historical `kot_batches` AND zero items assigned. Otherwise blocked with appropriate message. ConfirmationModal with destructive button.

### 4.3 Deactivation Modal

Title: "Deactivate [Kitchen Name]". Shows two radio option cards:

**Option 1 — Redirect KOTs:** "Items assigned to this kitchen will be temporarily redirected to another kitchen. Items remain orderable." Shows a SelectInput of all active kitchens excluding this one. Default selection: Main Kitchen.

**Option 2 — Disable items:** "All items assigned to this kitchen will be hidden from the ordering screen until reactivated."

If other kitchens have `fallback_kitchen_id` pointing to this kitchen (chain scenario), the modal shows: "The following kitchens redirect to [this kitchen]: [list]. They will also need new fallback assignments." For each chained kitchen, show a SelectInput for choosing a new fallback.

On confirm, in single transaction: set `is_active = 0` on the kitchen, set `fallback_kitchen_id` if Option 1, set items inactive if Option 2, update chained kitchens' fallback assignments, remove this kitchen from any Station Groups it belongs to automatically.

### 4.4 Add Kitchen Button

Visible in all modes. Always requires floor selection. Creates kitchen as inactive if mode is SINGULAR, active otherwise.

### 4.5 Station Groups Section

Below the kitchen cards, show a "Station Groups" section with heading in yellow color. A Station Group is shown as a card with the group name, routing strategy badge, list of member kitchen names, and a three-dot menu with Edit and Delete options.

**Add Station Group modal** — Fields: Group Name (required), Routing Strategy (three radio options — Round Robin, Least Loaded, Manual), Member Kitchens (multi-select showing all active kitchens for this branch). At least two kitchens must be selected. In FLOOR MODE, show a note: "For Floor Mode, all kitchens in a group should ideally be on the same floor. Cross-floor groups are allowed but floor routing applies first." On save, calls `POST /api/station-groups`.

**Edit Station Group modal** — same form pre-filled. Kitchens can be added or removed. If a kitchen is removed from the group, items assigned to the group are not affected — they continue routing to the remaining group members. Calls `PUT /api/station-groups/:id`.

**Delete Station Group** — only allowed if no items are currently assigned to this group (`items.station_group_id = this group's id`). If items exist, block and show: "Please reassign [N] items from this group before deleting." ConfirmationModal for empty groups.

---

## Part 5 — Menu Module: Item Kitchen and Station Group Assignment

### 5.1 Item Card Expanded State

In MENU MODE and FLOOR MODE (not in SINGULAR), show a "Kitchen Assignment" field in Section C of the expanded item card below the existing toggles.

The field is a SelectInput with a single combined list showing:

First section labeled "Kitchens" — all kitchens for the branch, both active and inactive. Active kitchens in normal white text. Inactive kitchens in muted grey text with a small "Inactive" badge. In FLOOR MODE, show the floor name beside each kitchen name for context (e.g. "Furnace Kitchen — Ground Floor").

Second section labeled "Station Groups" — all active station groups for the branch. Each option shows the group name and strategy badge (e.g. "Main Grill Group — Round Robin").

A divider separates the two sections visually.

If no assignment exists, show the field with red border and inline warning: "No kitchen assigned — KOTs will be blocked for this item."

If an inactive kitchen is selected, show inline warning: "This kitchen is inactive. KOTs will follow its fallback kitchen."

Auto-saves on change. Calls `PUT /api/menu/items/:id` with `kitchen_id` OR `station_group_id` (never both). Creates audit log `ITEM_KITCHEN_ASSIGNED`.

In SINGULAR mode, this field is completely hidden.

### 5.2 Item Card Collapsed State

In MENU or FLOOR mode, show a small badge below the variant count showing the assigned kitchen or station group name. Red "No Kitchen" badge if unassigned.

### 5.3 Bulk Kitchen Assignment

In the Menu module bulk operations section, add a "Bulk Kitchen Assignment" operation. Shows the combined kitchen + station group selector. Applies to all selected items. Requires explicit confirmation. Calls `PUT /api/menu/items/bulk-kitchen`. Creates audit log with affected count.

### 5.4 Unassigned Items Banner

When mode is MENU or FLOOR, show dismissible yellow banner at top of Menu module if any active items have both `kitchen_id = NULL` AND `station_group_id = NULL`.

---

## Part 6 — KOT Routing Logic

This completely replaces the Sprint 28 KOT routing logic. The `POST /api/orders/:id/kot` endpoint is updated as follows.

### 6.1 SINGULAR Mode

Existing v1 behavior. Single `kot_batch` created with `kitchen_id = Main Kitchen id`. No item-level routing.

### 6.2 MENU MODE and FLOOR MODE

**Step 1 — Resolve target kitchen for each item:**

For each `order_item_id` in the request, fetch the item's `kitchen_id` and `station_group_id`.

If both are NULL → add to blocked list.

If `kitchen_id` is set → resolve kitchen:
- If `kitchens.is_active = 1` → use this kitchen as target.
- If `kitchens.is_active = 0` → check `fallback_kitchen_id`.
  - If fallback exists and is active → use fallback kitchen as target.
  - If fallback is NULL (deactivated with Option 2, items disabled) → add to blocked list with message "Item '[name]' is assigned to an inactive kitchen with no fallback."

If `station_group_id` is set → resolve via Station Group routing (Step 2).

**Step 2 — Station Group routing:**

Fetch the station group and its routing strategy. Fetch all active member kitchens ordered by `sort_order`.

If no active member kitchens exist in the group → add item to blocked list: "Station Group '[name]' has no active kitchens."

If routing strategy is ROUND_ROBIN:
- Fetch `station_groups.round_robin_last_kitchen_id`.
- Find the next kitchen in the sorted member list after `round_robin_last_kitchen_id`. If `round_robin_last_kitchen_id` is NULL or the last kitchen in the list, wrap around to the first kitchen.
- Use that kitchen as target.
- Update `station_groups.round_robin_last_kitchen_id = target kitchen id` atomically inside the KOT transaction.

If routing strategy is LEAST_LOADED:
- For each active member kitchen, count pending `kot_batch_items` where `kot_batches.kitchen_id = member kitchen id` AND the associated order has status PENDING or IN_PROCESS (items not yet marked cooked). Use the kitchen with the lowest count as target. Ties broken by `sort_order` (lower sort order wins).

If routing strategy is MANUAL:
- Use Round Robin as the automatic routing strategy. Manual means the Admin/Manager can redistribute items after KOT is sent via drag-and-drop in the Kitchen Display. The initial routing for MANUAL strategy uses Round Robin to distribute evenly as a starting point.

**Step 3 — Floor validation (FLOOR MODE only):**

For takeaway and delivery orders (no `table_id`): skip floor validation entirely. Proceed to Step 4.

For dine-in orders: fetch `restaurant_tables.floor_id` for the order's table.

For each item's resolved target kitchen: check `kitchens.floor_id`. If `kitchens.floor_id` does not match `restaurant_tables.floor_id` AND the kitchen was not reached via a fallback chain → return 400: "Item '[name]' is assigned to '[kitchen name]' on a different floor. In Floor Mode, items must be assigned to a kitchen on the same floor as the table."

If the kitchen was reached via fallback (original kitchen was inactive), bypass the floor check — fallback overrides floor restriction.

**Step 4 — Block if any unresolved items:**

If blocked list is not empty → return 400:
```json
{
  "success": false,
  "error": {
    "code": "KITCHEN_UNASSIGNED",
    "message": "KOT cannot be sent. The following items have no kitchen assigned or their kitchen is inactive with no fallback.",
    "blocked_items": ["Item Name 1", "Item Name 2"]
  }
}
```

**Step 5 — Group items by resolved kitchen:**

Group all items by their resolved target `kitchen_id`. Each unique kitchen becomes one `kot_batch`.

**Step 6 — Create kot_batches in single transaction:**

For each kitchen group, insert one `kot_batches` row with `kitchen_id = resolved kitchen id`, `original_kitchen_id = NULL` (not redistributed yet). Insert `kot_batch_items` rows for each item in this group with `current_kitchen_id = NULL` (not redistributed yet).

If Round Robin was used, update `station_groups.round_robin_last_kitchen_id` in the same transaction.

All inserts and updates in one single SQLite transaction.

**Step 7 — Emit Socket.io events:**

Emit one `KOT_SENT` event per `kot_batch` via `emitToBranch`. Payload includes `kitchen_id`, `kot_batch_id`, `order_id`, `table_id`, `order_type`, and the items array for that specific batch. Kitchen Display screens filter by `kitchen_id`.

---

## Part 7 — Kitchen Display: Complete Redesign

The KITCHEN tab in the Orders module is completely replaced. The new design has two distinct views depending on the logged-in user's role.

### 7.1 Admin and Manager View — Multi-Kitchen Horizontal Scroll

The full content area of the KITCHEN tab shows a horizontally scrollable row of kitchen cards. Each card represents one kitchen. Maximum 4 cards visible at once. The user can scroll horizontally to see more kitchens.

**Top bar of the Kitchen Display:**
- Title "Kitchen Display" in white bold text.
- Current time shown below the title, updating every second.
- A brief instruction line in muted text: "Items can be dragged between kitchens. Mark individual items as cooked when ready."
- On the right side, a "Showing" dropdown listing all kitchens plus "All Kitchens" (default). Selecting a specific kitchen scrolls to that card and highlights it.

**Individual Kitchen Card (Admin/Manager view):**

Each card is a vertically long column filling the full height of the content area below the top bar. Card width is fixed at approximately 320px. Cards are separated by a subtle divider.

Card header (fixed, does not scroll): Kitchen name in white bold 14px. Floor name in muted text 11px below the name. A small colored status dot (green if active, red if inactive). A pending items count badge: "[N] items pending."

Card body (scrollable vertically within the card): Items grouped by table. Each table group shows a table header row: Table name or order type reference (e.g. "Table 3" or "Takeaway — Ravi") in bold 12px with the elapsed time since KOT was sent in the accent color (e.g. "00:24"). Below the table header, list each individual item assigned to this kitchen from this table's order. Each item row shows: item name and variant in white 12px, quantity badge, and a "Mark Cooked" button — a small circular checkmark button on the right side of the item row. When tapped, the item is marked as cooked (described in 7.3). A thin divider separates item rows within a table group. A slightly thicker divider separates table groups within a card.

If a kitchen card has no pending items, show a centered empty state inside the card: a checkmark icon and "All caught up" in muted text.

**Drag and Drop between kitchen cards (Admin/Manager only):**

Each individual item row is draggable. The user can drag an item from one kitchen card and drop it onto another kitchen card. While dragging, the item row shows a drag handle icon on the left and a slight opacity reduction. The target kitchen card highlights with a blue border (`#7EC8E3`) when an item is dragged over it.

On drop, call `POST /api/kot/redistribute-item` with `kot_batch_item_id`, `to_kitchen_id`, and `redistributed_by` from JWT. The server updates `kot_batch_items.current_kitchen_id = to_kitchen_id`, inserts a `kot_item_redistributions` row, checks if the source batch is now empty and if so sets `kot_batches.delivery_status = 'VOID'` on that batch. Emits `KOT_REDISTRIBUTED` Socket.io event so all connected Kitchen Display screens update in real time. The dragged item disappears from the source kitchen card and appears in the target kitchen card under the correct table group header. If the table group in the source card is now empty (last item dragged away), the entire table group header and its items are removed from the source card with a smooth fade-out animation.

Items can be dragged to any kitchen including kitchens on different floors. No floor restriction on drag-and-drop redistribution. This is intentional — it is the manual override mechanism for the "oven broken" scenario.

### 7.2 Kitchen Staff View — Full Screen Single Kitchen

When a Kitchen Staff user opens the KITCHEN tab, they see a completely different full-screen view dedicated to their assigned kitchen only.

If the user has no `kitchen_id` assigned, show a full-screen empty state: centered kitchen icon, "No kitchen assigned to your account" in white 14px, "Please ask your admin to assign you to a kitchen from Business Configuration." in muted 12px.

If the user has a `kitchen_id` assigned, show the following full-screen layout:

**Full screen header (fixed):**
Kitchen name in white bold 20px centered at the top. Floor name in muted 13px below. Current time on the right side updating every second. Pending items count on the left: "[N] items pending" in the accent color.

**Full screen body (scrollable):**
Items grouped by table exactly like the Admin/Manager card body but with more generous spacing and larger text since the full screen width is available. Table header row: Table name or reference in bold 14px, elapsed time in accent color 13px. Item rows: item name and variant in white 14px, quantity badge slightly larger, "Mark Cooked" button larger and more prominent — a full pill-shaped button labeled "Mark Cooked" in the accent color, wide enough to tap comfortably on a touch screen.

No drag handles are shown anywhere. No dragging is possible from this view.

Empty state when no pending items: full-screen centered checkmark icon, "All caught up" in white 16px, "Waiting for new orders..." in muted 13px.

### 7.3 Mark Item as Cooked

When any user taps "Mark Cooked" on an item:
- Call `PUT /api/kot/items/:kotBatchItemId/mark-cooked` with `marked_by` from JWT.
- Server sets a `cooked_at` timestamp on the `kot_batch_items` row (add `cooked_at` as DATETIME NULLABLE to `kot_batch_items` table, default NULL).
- The item row in the Kitchen Display shows a green checkmark and the item text becomes muted/strikethrough to indicate it is done.
- The pending items count in the card header decrements by 1.
- If all items in a table group within a kitchen card are marked cooked, the table group header shows a "All Cooked" green badge.
- If all items across all kitchen cards for an order are marked cooked, emit `ALL_ITEMS_COOKED` Socket.io event to all devices so waiters/cashiers can be notified that the order is ready.
- Emits `KOT_ITEM_COOKED` Socket.io event via `emitToBranch` with `kot_batch_item_id`, `kitchen_id`, `order_id`.

Mark Cooked is available to both Kitchen Staff (in their full screen view) and Admin/Manager (in the multi-card view). No special permission needed for this action beyond `ACCESS_ORDERS`.

### 7.4 Real-Time Updates

The Kitchen Display listens for the following Socket.io events and updates reactively without page reload:

`KOT_SENT` — when received, add new item rows to the appropriate kitchen card(s). For Admin/Manager view, items appear in the correct kitchen card. For Kitchen Staff view, only events where `kitchen_id = user.kitchen_id` trigger an update.

`KOT_REDISTRIBUTED` — when received, remove the item from the source kitchen card and add it to the target kitchen card. Update empty state logic.

`KOT_ITEM_COOKED` — when received, update the item row to show the cooked state.

`KITCHEN_UPDATED` — when received, reload the kitchen list and refresh the display layout.

---

## Part 8 — Staff Management: Kitchen Assignment

In Staff Management, when creating or editing a user with Kitchen Staff role, show an "Assigned Kitchen" SelectInput showing all active kitchens for the branch. Optional at creation time. A Kitchen Staff user with no kitchen assigned will see the empty state screen described in 7.2.

In the Staff Detail View (Sprint 23), for Kitchen Staff users, show "Kitchen" field in the left profile column. Shows assigned kitchen name or "Not assigned" in muted text.

Kitchen assignment via Staff Management calls the existing `PUT /api/staff/:id` endpoint with the updated `kitchen_id`.

---

## Part 9 — POS Ordering Screen: Item Visibility in FLOOR MODE

In FLOOR MODE, when a waiter opens the POS ordering screen for a dine-in table, the menu data is filtered based on the table's floor. Pass `floor_id` as a query parameter to `GET /api/menu/pos-data`.

An item is shown on the ordering screen if:
- Its assigned kitchen (`items.kitchen_id`) has `kitchens.floor_id = table's floor_id` AND that kitchen is active, OR
- Its assigned kitchen is inactive but has a fallback kitchen — show the item (it is still orderable, KOT will redirect), OR
- It is assigned to a Station Group — always show regardless of floor (Station Group routing handles kitchen selection at KOT time), OR
- Its `items.is_active = 0` — always hidden regardless of above rules.

For takeaway and delivery orders, always return full menu with no floor filtering.

In SINGULAR and MENU MODE, `floor_id` parameter is ignored and all active items are returned.

---

## Part 10 — API Endpoints

All endpoints use `branchContextMiddleware` scoped to `req.branch.id`.

**GET /api/kitchen-config** — requires `ACCESS_SETTINGS`. Returns `kitchen_config` row for active branch. If no row exists, returns `{ routing_mode: 'SINGULAR' }`.

**PUT /api/kitchen-config** — requires `CAN_MANAGE_KITCHENS`. Accepts `{ routing_mode, option? }`. Validates no active orders. Executes mode switch logic. Returns updated config.

**GET /api/kitchens** — requires `ACCESS_SETTINGS`. Returns all kitchens with floor name joined, assigned staff count, and fallback kitchen name. Accepts `?active_only=true`.

**POST /api/kitchens** — requires `CAN_MANAGE_KITCHENS`. Accepts `{ name, floor_id }`. Validates `floor_id` exists in floors table for this branch. Validates name unique within branch. Auto-sets `is_active = 0` if routing_mode is SINGULAR. Returns created kitchen.

**PUT /api/kitchens/:id** — requires `CAN_MANAGE_KITCHENS`. Updates name and floor. Returns updated kitchen.

**PUT /api/kitchens/:id/deactivate** — requires `CAN_MANAGE_KITCHENS`. Blocks if `is_main = 1`. Accepts `{ option: 'REDIRECT' | 'DISABLE_ITEMS', fallback_kitchen_id?, chained_fallbacks?: [{ kitchen_id, new_fallback_id }] }`. Executes deactivation in single transaction including chain updates. Removes kitchen from any Station Groups it belongs to. Returns updated kitchen.

**PUT /api/kitchens/:id/reactivate** — requires `CAN_MANAGE_KITCHENS`. Restores kitchen, clears `fallback_kitchen_id`, restores items where `deactivated_with_kitchen = 1`. Returns updated kitchen.

**DELETE /api/kitchens/:id** — requires `CAN_MANAGE_KITCHENS`. Validates zero historical `kot_batches` AND zero assigned items. Hard deletes.

**POST /api/kitchens/:id/assign-staff** — requires `CAN_MANAGE_KITCHENS`. Accepts `{ user_ids: number[] }`. Full replacement of staff assignment for this kitchen. Returns updated kitchen with staff list.

**GET /api/kitchens/:id/deactivation-impact** — requires `CAN_MANAGE_KITCHENS`. Returns `{ affected_items_count, chained_kitchens, available_fallback_kitchens }` for rendering the Deactivation Modal.

**GET /api/station-groups** — requires `ACCESS_SETTINGS`. Returns all station groups with member kitchen names and routing strategy.

**POST /api/station-groups** — requires `CAN_MANAGE_KITCHENS`. Accepts `{ name, routing_strategy, kitchen_ids: number[] }`. Validates at least two kitchens. Validates all kitchens belong to active branch. Creates group and members in transaction. Returns created group.

**PUT /api/station-groups/:id** — requires `CAN_MANAGE_KITCHENS`. Updates name, strategy, and member list (full replacement). Returns updated group.

**DELETE /api/station-groups/:id** — requires `CAN_MANAGE_KITCHENS`. Validates zero items assigned. Hard deletes.

**PUT /api/menu/items/:id** — already exists. Ensure it accepts `kitchen_id` OR `station_group_id`. Enforce that only one can be non-null at a time. Validate kitchen or group belongs to active branch.

**PUT /api/menu/items/bulk-kitchen** — requires `ACCESS_MENU`. Accepts `{ item_ids: number[], kitchen_id?, station_group_id? }`. Exactly one of kitchen_id or station_group_id must be provided. Updates all items. Returns updated count.

**GET /api/menu/pos-data** — already exists. Update to accept optional `floor_id` query parameter and apply filtering logic described in Part 9 when routing_mode is FLOOR.

**POST /api/kot/redistribute-item** — requires `CAN_REDISTRIBUTE_KOT`. Accepts `{ kot_batch_item_id, to_kitchen_id }`. Updates `kot_batch_items.current_kitchen_id`. Sets `original_kitchen_id` on the batch if not already set. Checks if source batch is empty and voids it. Inserts `kot_item_redistributions` row. Emits `KOT_REDISTRIBUTED` event. Returns success.

**PUT /api/kot/items/:kotBatchItemId/mark-cooked** — requires `ACCESS_ORDERS`. Sets `cooked_at` on `kot_batch_items`. Checks if all items in the order are cooked and emits `ALL_ITEMS_COOKED` if so. Emits `KOT_ITEM_COOKED` event. Returns updated item.

**GET /api/kot/pending** — requires `ACCESS_ORDERS`. Returns all pending KOT batch items for the active branch grouped by kitchen. Accepts `?kitchen_id=` filter. Used to populate Kitchen Display on initial load. Returns items where `cooked_at IS NULL` grouped by `current_kitchen_id` (or `kot_batches.kitchen_id` if `current_kitchen_id` is NULL), then by order/table.

---

## Part 11 — Socket.io Events

Add to `sync_events` table and emit via `emitToBranch`:

**`KOT_SENT`** — updated payload now includes `kitchen_id`, `kot_batch_id`, items array for this batch only.

**`KOT_REDISTRIBUTED`** — payload: `{ kot_batch_item_id, from_kitchen_id, to_kitchen_id, order_id, item_name, branch_id }`.

**`KOT_ITEM_COOKED`** — payload: `{ kot_batch_item_id, kitchen_id, order_id, branch_id }`.

**`ALL_ITEMS_COOKED`** — payload: `{ order_id, table_id, branch_id }`. Consumed by waiter/cashier devices to notify that food is ready.

**`KITCHEN_UPDATED`** — payload: `{ branch_id }`. All devices refresh kitchen data.

---

## Part 12 — Audit Logging

Use these action strings:

- `KITCHEN_CREATED`, `KITCHEN_UPDATED`, `KITCHEN_DEACTIVATED`, `KITCHEN_REACTIVATED`, `KITCHEN_DELETED`
- `KITCHEN_MODE_UPDATED` — include old_mode, new_mode, option chosen
- `KITCHEN_MODE_SWITCHED_WITH_ORDER_CANCELLATION` — include cancelled_order_count
- `KITCHEN_STAFF_ASSIGNED`
- `STATION_GROUP_CREATED`, `STATION_GROUP_UPDATED`, `STATION_GROUP_DELETED`
- `ITEM_KITCHEN_ASSIGNED` — include item_id, old assignment, new assignment
- `BULK_KITCHEN_ASSIGNED` — include kitchen_id or group_id, affected count
- `KITCHEN_FALLBACK_ASSIGNED`
- `KITCHEN_CHAIN_FALLBACK_UPDATED`
- `ITEMS_DEACTIVATED_WITH_KITCHEN`, `ITEMS_RESTORED_WITH_KITCHEN`

Note: drag-and-drop redistributions are NOT logged in audit_logs per the confirmed decision. They are stored only in `kot_item_redistributions` table.

---

## Part 13 — What Should Work After This Sprint

### Scenario 1 — Single kitchen multiple floors (SINGULAR)
Branch has 3 floors but one kitchen. SINGULAR mode selected. All KOTs go to Main Kitchen regardless of which floor the table is on. Kitchen Display shows one full-screen card for Kitchen Staff. Exactly v1 behavior.

### Scenario 2 — Multiple kitchens different items (MENU MODE)
Italian restaurant. One floor. Grill Kitchen (steaks, kebabs), Cold Kitchen (salads, desserts), Bar (drinks). Admin selects MENU MODE. Assigns each item to its kitchen. Waiter orders steak, salad, mojito. KOT splits into three batches. Each kitchen sees only its items.

### Scenario 3 — Multiple kitchens same items (MENU MODE + Station Group)
Large restaurant. Two identical main kitchens — Kitchen North and Kitchen South — both producing the same full menu. Admin creates Station Group "Main Production" with both kitchens, strategy Round Robin. Assigns all items to this group. Order 1: KOT goes to Kitchen North. Order 2: KOT goes to Kitchen South. Order 3: KOT goes to Kitchen North. Balanced automatically.

### Scenario 4 — Independent floors (FLOOR MODE)
2-floor restaurant. Floor 1 has Kitchen A and Kitchen B. Floor 2 has Kitchen C and Kitchen D. Admin selects FLOOR MODE. Table on Floor 1 orders items assigned to Kitchen A and Kitchen B — two KOT batches, both on Floor 1. Table on Floor 2 orders items assigned to Kitchen C — one batch on Floor 2. No cross-floor routing. Kitchen C's oven breaks. Manager opens Kitchen Display, drags Kitchen C's pending items to Kitchen D. Item moves in real time.

### Scenario 5 — Station Group in Floor Mode
Floor 2 has Grill Station 1 and Grill Station 2, both producing same items. Admin creates Station Group "Floor 2 Grill" with both kitchens. Items assigned to this group. In FLOOR MODE, a table on Floor 2 orders. KOT routes to the group. Round Robin distributes between the two grill kitchens on Floor 2.

### Scenario 6 — Kitchen Deactivation Chain
Kitchens: Main (Floor 1), B (Floor 2), C (Floor 3). Admin deactivates C with fallback B. Admin then deactivates B. Modal shows chain: "Kitchen C redirects to B. Where should Kitchen C's KOTs go?" Admin selects Main. Both deactivations complete in one transaction. All KOTs now reach Main Kitchen.

### Scenario 7 — Switching to SINGULAR
Branch in MENU MODE with Main, B, C. Admin switches to SINGULAR, chooses Redirect. B and C auto-deactivate with `fallback_kitchen_id = Main`, `deactivated_by_mode_switch = 1`. Admin switches back to MENU MODE. B and C auto-reactivate. Items and assignments restored exactly.

---

## Part 14 — Rules and Constraints

- Main Kitchen (`is_main = 1`) can never be deactivated. API and UI both enforce this absolutely.
- Every kitchen must have a `floor_id`. API rejects kitchen creation without a valid `floor_id` from the branch's existing floors.
- Floor dropdown in kitchen creation/edit always fetches live from the `floors` table. No hardcoded values.
- An item can have `kitchen_id` OR `station_group_id` set, never both. API enforces this.
- A kitchen can belong to multiple Station Groups simultaneously.
- When a kitchen is deactivated, it is automatically removed from all Station Groups it belongs to. On reactivation, it is NOT automatically added back — admin must re-add it manually.
- Round Robin state (`round_robin_last_kitchen_id`) is updated atomically inside the KOT transaction to prevent race conditions.
- Drag-and-drop redistribution is for this KOT batch only. It does NOT change the item's permanent kitchen assignment in the Menu module.
- `kot_batches` rows are never deleted. Empty batches are marked `delivery_status = 'VOID'` and excluded from the Kitchen Display but preserved for audit.
- `cooked_at` on `kot_batch_items` is set once and never cleared or changed.
- `ALL_ITEMS_COOKED` event fires only when every `kot_batch_item` for an order has `cooked_at` set and `current_kitchen_id` or `kitchen_id` resolved — including redistributed items.
- Do not modify billing, receipt generation, stock deduction, order lifecycle beyond the soft-cancel described above, analytics, branch management, attendance, loyalty, suppliers, purchase orders, reservations, merge tables, transfer tables, or any Sprint 1 through 27 feature beyond what is explicitly described above.
