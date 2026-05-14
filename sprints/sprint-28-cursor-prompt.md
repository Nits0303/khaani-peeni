# Sprint 28 — Multi-Kitchen KOT Routing System
## Cursor-Ready Prompt

---

You are working on the khaani-peeni Restaurant POS desktop application. Sprints 1 through 27 are complete. This sprint introduces Sprint 28: the Multi-Kitchen KOT Routing System — a branch-level enhancement that allows restaurants with multiple physical kitchens to automatically split and route KOT batches to the correct kitchen based on item-level assignments.

This sprint is purely additive. Nothing from any previous sprint is removed or broken. All existing KOT flow, billing, receipt, stock deduction, order lifecycle, menu management, and all other systems from Sprints 1 through 27 must continue to work exactly as before. The current single-kitchen KOT behavior (v1) is preserved as the SINGULAR mode and remains the default for all existing branches.

Read everything completely before writing a single line of code. Every decision has been pre-made and described precisely below. Do not improvise on any logic, layout, or behavior that is specified here.

---

## Part 1 — Overview and Modes

The multi-kitchen system operates at the branch level. Each branch has a single kitchen mode that governs how KOT routing works for that entire branch. There are three modes:

**SINGULAR** — This is the default mode and preserves the existing v1 behavior exactly. There is only one kitchen in this mode. All KOT batches go to that single kitchen. No item-level routing is performed. No kitchen assignment is required on menu items. This mode is automatically assigned to all existing branches during migration.

**FLOOR_LOCKED** — The branch has multiple kitchens, and each kitchen is assigned to a specific floor. A kitchen in this mode only receives KOTs from tables that belong to its assigned floor. A single floor can have multiple kitchens. Item-level routing still applies within a floor — if a floor has two kitchens (e.g., a grill kitchen and a cold kitchen), items on that floor are still routed to the correct kitchen based on their kitchen assignment. Takeaway and Delivery orders have no floor — in FLOOR_LOCKED mode these orders bypass the floor check entirely and follow UNIVERSAL routing logic (item assignment only, no floor validation).

**UNIVERSAL** — The branch has multiple kitchens and floor does not matter for routing. Every KOT is routed purely based on the item's assigned kitchen. Tables from any floor can send to any kitchen.

---

## Part 2 — Database Schema

Create a new Drizzle migration file (next in sequence after Sprint 27's last migration). This migration creates the following new table, modifies existing tables, and seeds default data for existing branches.

### New Table: kitchens

Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` as TEXT NOT NULL referencing branches.id, `name` as TEXT NOT NULL (e.g. "Furnace Kitchen", "Italian Station", "Café"), `mode` as TEXT NOT NULL DEFAULT 'SINGULAR' — one of SINGULAR, FLOOR_LOCKED, UNIVERSAL — this is a branch-level setting stored on every kitchen row for query convenience but the branch has one consistent mode across all its kitchens, `floor_id` as INTEGER NULLABLE referencing floors.id (only relevant when mode is FLOOR_LOCKED — null for SINGULAR and UNIVERSAL), `is_active` as INTEGER DEFAULT 1, `created_at`, `updated_at`.

Add index `idx_kitchens_branch` on `(branch_id, is_active)`.
Add index `idx_kitchens_floor` on `(floor_id)`.
Add UNIQUE constraint on `(branch_id, name)` — no two kitchens in the same branch can have the same name.

### New Table: branch_kitchen_config

This table stores the branch-level kitchen mode setting. One row per branch. Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` as TEXT NOT NULL UNIQUE referencing branches.id, `mode` as TEXT NOT NULL DEFAULT 'SINGULAR' — one of SINGULAR, FLOOR_LOCKED, UNIVERSAL, `updated_at`.

### Modify: items table

Add column `kitchen_id` as INTEGER NULLABLE referencing kitchens.id. Default NULL for all existing rows. This column is only relevant and enforced when the branch kitchen mode is FLOOR_LOCKED or UNIVERSAL. In SINGULAR mode it is stored but completely ignored in routing logic.

### Modify: users table

Add column `kitchen_id` as INTEGER NULLABLE referencing kitchens.id. Default NULL for all existing rows. This is only relevant for users whose role has the Kitchen Staff role_key. For all other roles this column is ignored.

### Modify: kot_batches table

Add column `kitchen_id` as INTEGER NULLABLE referencing kitchens.id. Default NULL for all existing rows (these map to the default Main Kitchen created in migration). This records which kitchen this batch was routed to. This is set at KOT creation time and never changes after that — even on reprint.

### Migration Seed for Existing Data

In the same migration, after creating the tables and adding the columns, perform the following seed operations gated by checking whether any rows exist in the `kitchens` table for each branch:

For each existing branch in the branches table:
- Insert one row into `branch_kitchen_config` with `mode = 'SINGULAR'` for that branch.
- Insert one row into `kitchens` with `name = 'Main Kitchen'`, `mode = 'SINGULAR'`, `floor_id = NULL`, `is_active = 1` for that branch.
- Update all existing `kot_batches` rows for that branch to set `kitchen_id` = the newly created Main Kitchen id.
- Update all existing users with Kitchen Staff role_key for that branch to set `kitchen_id` = the Main Kitchen id.

This ensures zero data loss and complete backward compatibility.

---

## Part 3 — New Permission Flag

Add a new permission flag `CAN_MANAGE_KITCHENS` to the master permission set in the codebase. Update the role seeding logic so that:

- **Admin** — granted
- **Manager** — granted
- **Waiter** — NOT granted
- **Cashier** — NOT granted
- **Kitchen Staff** — NOT granted

Seed this flag for all existing branches via the migration and ensure new branch creation (Sprint 22 BMS) also seeds it correctly for all five default roles.

---

## Part 4 — Kitchen Management UI in Business Configuration

Inside Restaurant Settings → Business Configuration, add a new section at the bottom of this sub-section titled "Kitchen Management" in the yellow color (`#F0D080`). This section is accessible to users with `CAN_MANAGE_KITCHENS` permission — Admin and Manager only. All other roles do not see this section.

### 4.1 Kitchen Mode Selector

At the very top of the Kitchen Management section, show a mode selector with three clearly labeled options presented as large selectable cards side by side:

**Singular** card — description: "One kitchen receives all KOTs. No routing required. Best for small restaurants." Show a single kitchen icon.

**Floor-Locked** card — description: "Each kitchen is assigned to a specific floor. Tables on that floor send KOTs to kitchens on the same floor. Multiple kitchens per floor are supported." Show a floor/building icon.

**Universal** card — description: "Multiple kitchens across all floors. KOTs are routed based on item assignment only. Floor does not affect routing." Show a network/routing icon.

The currently active mode is highlighted with the accent color border (`#E87C6C`).

When the admin changes the mode, show a ConfirmationModal before applying. The modal message depends on the transition:

- Switching TO SINGULAR from any other mode: "Switching to Singular mode will disable all kitchen routing. All KOTs will be sent to the Main Kitchen. Your item kitchen assignments will be preserved but ignored. Are you sure?"
- Switching TO FLOOR_LOCKED or UNIVERSAL from SINGULAR: "Switching to [mode] mode requires all menu items to have a kitchen assigned. Items without a kitchen assignment will block KOT sending. You can assign kitchens to items from the Menu module. Are you sure?"
- Switching between FLOOR_LOCKED and UNIVERSAL: "This will change how kitchen routing works. Existing item assignments are preserved. Are you sure?"

On confirmation, call `PUT /api/kitchens/config` to update the `branch_kitchen_config` row and update the `mode` column on all kitchens rows for this branch to match. Show a success toast: "Kitchen mode updated."

After confirming a switch away from SINGULAR, if any items have `kitchen_id = NULL`, show a persistent yellow warning banner below the mode selector: "Warning: [N] menu items have no kitchen assigned. KOTs will be blocked until all items are assigned. Go to Menu to assign kitchens." The number updates in real time. This banner disappears automatically when all items have a kitchen assigned.

### 4.2 Kitchen Cards

Below the mode selector, show all kitchens for the active branch as a list of cards. Each card shows:

- Kitchen name in white bold text
- Floor badge (only visible in FLOOR_LOCKED mode) showing the assigned floor name in the blue color (`#7EC8E3`), or "No Floor Assigned" in the red color if floor_id is null
- Number of staff assigned badge in muted text: "X staff assigned"
- Active/Inactive status badge
- A three-dot menu button at the top right of the card

In FLOOR_LOCKED mode, if a floor exists in the branch but has no kitchen assigned to it, show a warning card or notice below the kitchen cards list: "Warning: The following floors have no kitchen assigned — [floor names]. Tables on these floors will have their KOTs blocked in Floor-Locked mode." Use the yellow color for this warning.

In SINGULAR mode, only one kitchen card is shown (the Main Kitchen). The "Add Kitchen" button is hidden and a note is shown: "Switch to Floor-Locked or Universal mode to add multiple kitchens."

### 4.3 Three-Dot Menu Per Kitchen Card

Each kitchen card's three-dot menu contains the following options:

**Edit Kitchen** — opens the Edit Kitchen modal (same as create modal, pre-filled). Allows changing the kitchen name and floor assignment (in FLOOR_LOCKED mode). Calls `PUT /api/kitchens/:id`. Creates audit log entry `KITCHEN_UPDATED`.

**Assign Staff** — opens the Assign Staff modal. This modal shows a searchable list of all active users in the active branch whose role has `role_key = 'KITCHEN_STAFF'`. Each user row shows their name and current kitchen assignment (if any). The admin can select/deselect users to assign or unassign them to this kitchen. A user can only be assigned to one kitchen at a time — assigning them to a new kitchen automatically removes them from their previous one. Show a warning if a user is being moved from another kitchen: "This staff member is currently assigned to [other kitchen name]. They will be reassigned to [this kitchen name]." On save, call `POST /api/kitchens/:id/assign-staff` with the selected user_ids array. Creates audit log `KITCHEN_STAFF_ASSIGNED`. Returns updated kitchen with new staff count.

**Deactivate Kitchen** — sets `is_active = 0`. Before deactivating, check if any active orders have `kot_batches` with this `kitchen_id` that are not yet completed. If yes, block deactivation and show: "This kitchen has active KOT batches. Please ensure all active orders are completed before deactivating." If any menu items are assigned to this kitchen (`items.kitchen_id = this kitchen`), show a warning (not a block): "Note: [N] menu items are assigned to this kitchen. They will need to be reassigned to another kitchen." The admin can still proceed. Creates audit log `KITCHEN_DEACTIVATED`.

**Delete Kitchen** — available only if the kitchen has zero historical `kot_batches` AND zero items assigned to it. If historical KOT batches exist, block hard delete: show "This kitchen has historical KOT records and cannot be permanently deleted. You can deactivate it instead." If active items are assigned to it, block and show: "Please reassign all [N] menu items from this kitchen before deleting." If both conditions pass, show ConfirmationModal with destructive Confirm button. On confirm, call `DELETE /api/kitchens/:id`. Creates audit log `KITCHEN_DELETED`.

### 4.4 Add Kitchen Button

An "Add Kitchen" button using the accent color appears at the top right of the Kitchen Management section. It is hidden in SINGULAR mode.

Clicking it opens the Add Kitchen modal with these fields:

- Kitchen Name — TextInput, required. Validated unique within the branch.
- Floor Assignment — SelectInput showing all floors for the active branch. Only visible and required when the branch mode is FLOOR_LOCKED. In UNIVERSAL mode this field is hidden.

On save, call `POST /api/kitchens`. Creates audit log `KITCHEN_CREATED`. Returns the created kitchen. The new kitchen card appears immediately.

---

## Part 5 — Menu Module: Item-Level Kitchen Assignment

The kitchen assignment field on menu items is only visible and relevant when the branch kitchen mode is FLOOR_LOCKED or UNIVERSAL. In SINGULAR mode, this field is completely hidden from the menu UI.

### 5.1 Item Card — Expanded State (Section C: Item-Level Fields)

In the expanded item card in the Menu module (Section C as defined in the existing architecture), add a new field below the existing `is_taxable` and `show_in_menu` toggles:

**Kitchen** — a SelectInput dropdown showing all active kitchens for the current branch. Placeholder: "Assign a kitchen..." Options: all active kitchen names. In FLOOR_LOCKED mode, show the floor name beside each kitchen name for clarity (e.g. "Furnace Kitchen — Ground Floor"). A "No Kitchen" or clear option is not available — once a kitchen is assigned it can only be changed to another kitchen, not cleared. If the item currently has no kitchen assigned, show the field with a red border and an inline warning below it: "No kitchen assigned — KOTs will be blocked for this item."

This field auto-saves using the same auto-save behavior as all other item fields (on blur/change, debounced 500ms, shows "Saving..." → "Saved" feedback). The save calls `PUT /api/menu/items/:id` with the updated `kitchen_id`. Creates audit log `ITEM_KITCHEN_ASSIGNED` only when the value actually changes (consistent with the existing meaningful-change-only audit rule).

### 5.2 Item Card — Collapsed State

In the collapsed item card, when the branch mode is FLOOR_LOCKED or UNIVERSAL, show a small kitchen badge below the variant count and price range. The badge shows the assigned kitchen name in muted text. If no kitchen is assigned, show a small red "No Kitchen" badge with a warning icon to draw admin attention.

### 5.3 Bulk Kitchen Assignment

In the existing bulk operations section of the Menu module (Section 16.14), add a third bulk operation option alongside the existing bulk availability toggle and bulk price update:

**Bulk Kitchen Assignment** — Admin selects multiple items and assigns them all to the same kitchen in one action. A kitchen SelectInput appears showing all active kitchens. On confirm, calls `PUT /api/menu/items/bulk-kitchen` with `{ item_ids[], kitchen_id }`. Requires explicit confirmation before execution (consistent with existing bulk operation rules). Logged with user_id, timestamp, and affected items count.

### 5.4 Unassigned Items Warning in Menu Module

When branch mode is FLOOR_LOCKED or UNIVERSAL, show a dismissible yellow banner at the top of the Menu module page if any active items have `kitchen_id = NULL`: "Kitchen routing is enabled but [N] items have no kitchen assigned. KOTs will be blocked for these items. Use bulk assignment to fix this quickly." Clicking the banner scrolls the view to the first unassigned item or activates a filter showing only unassigned items.

---

## Part 6 — Staff Management: Kitchen Assignment

### 6.1 Staff Create and Edit

In the Staff and Role Management sub-section of Restaurant Settings, when creating or editing a staff member whose assigned role has `role_key = 'KITCHEN_STAFF'`, show an additional field:

**Assigned Kitchen** — a SelectInput showing all active kitchens for the branch. This field appears only for Kitchen Staff role. For all other roles this field is hidden entirely. The field is optional at creation time — a Kitchen Staff member can be created without a kitchen assignment. If no kitchen is assigned, show an inline note: "This staff member will not receive any KOTs until a kitchen is assigned."

Saving a staff member with a new kitchen assignment (or changed assignment) calls the existing `PUT /api/staff/:id` endpoint with the updated `kitchen_id`. Creates audit log `STAFF_KITCHEN_ASSIGNED`.

Note: Kitchen assignment can also be done from Business Configuration → Kitchen Management → Assign Staff (Part 4.3). Both paths update the same `users.kitchen_id` column. They are two access points to the same operation.

### 6.2 Staff Detail Modal

In the existing Staff Detail View (Sprint 23), for Kitchen Staff users, show the assigned kitchen in the left column profile section below the Shift field. Label it "Kitchen" with the kitchen name as the value, or "Not assigned" in muted text if null.

---

## Part 7 — KOT Routing Logic

This is the core of the sprint. The existing `POST /api/orders/:id/kot` endpoint must be updated to implement the routing logic described below. The endpoint currently accepts `{ item_ids[] }` in the body — this does not change. The routing happens server-side automatically.

### 7.1 Fetch Branch Kitchen Mode

At the start of the KOT endpoint handler, after authenticating and validating the order, fetch the `branch_kitchen_config` row for `req.branch.id`. Extract the `mode` value.

### 7.2 SINGULAR Mode

If mode is SINGULAR, execute the existing v1 KOT logic exactly as before. Fetch the single active kitchen for the branch (where `is_active = 1`). Create one `kot_batch` with that `kitchen_id`. No item-level routing is performed. Return as normal.

### 7.3 FLOOR_LOCKED and UNIVERSAL Mode

If mode is FLOOR_LOCKED or UNIVERSAL, execute the following routing logic:

**Step 1 — Resolve kitchen for each item:**

For each `order_item_id` in the request's `item_ids` array:
- Fetch the `order_item` row to get `variant_id`.
- Fetch the `variant` row to get `item_id`.
- Fetch the `item` row to get `kitchen_id`.
- If `kitchen_id` is NULL → add this item to a "blocked items" list with its `item_name_snapshot`.

**Step 2 — Validate no unassigned items:**

If the "blocked items" list is not empty, return a 400 error immediately with no database changes:

```json
{
  "success": false,
  "error": {
    "code": "KITCHEN_UNASSIGNED",
    "message": "KOT cannot be sent. The following items have no kitchen assigned",
    "unassigned_items": ["Item Name 1", "Item Name 2"]
  }
}
```

The frontend shows this as an error toast listing the unassigned items, giving the admin/waiter enough information to resolve the issue.

**Step 3 — Floor validation (FLOOR_LOCKED mode only):**

Fetch the order's `table_id`. If `table_id` is NULL (takeaway or delivery order), skip this step entirely and proceed to Step 4 — takeaway/delivery orders bypass floor validation.

If `table_id` is not NULL, fetch `restaurant_tables.floor_id` for that table.

For each item, fetch `kitchens.floor_id` for the item's assigned kitchen. If `kitchens.floor_id` is NULL (the kitchen has no floor assigned), treat this as a configuration error and return 400: `"Kitchen '[kitchen name]' has no floor assigned. Please assign a floor to this kitchen in Business Configuration before sending KOTs."`.

If `kitchens.floor_id` does not match `restaurant_tables.floor_id`, return 400: `"Item '[item name]' is assigned to '[kitchen name]' on a different floor. In Floor-Locked mode, items must be assigned to a kitchen on the same floor as the table."`.

**Step 4 — Group items by kitchen:**

Group all items from the `item_ids` array by their resolved `kitchen_id`. Each unique `kitchen_id` becomes one KOT batch group.

Example: if the order has 5 items — 2 assigned to Kitchen A, 2 assigned to Kitchen B, and 1 assigned to Kitchen C — this produces 3 groups.

**Step 5 — Create one kot_batch per group:**

For each kitchen group, inside a single SQLite transaction:
- Insert one `kot_batches` row with `order_id`, `sent_by` from JWT, `sent_at` as current timestamp, `delivery_status = 'SENT'`, `retry_count = 0`, and `kitchen_id` = the group's kitchen id.
- Insert `kot_batch_items` rows for each item in this group, linking to the new `kot_batch_id`.

All `kot_batches` inserts for all groups happen in one single transaction. If any insert fails, roll back all inserts for this KOT send — do not create partial batches.

**Step 6 — Update order_items.kot_sent_at:**

For all `order_item_id` values in the request, update `order_items.kot_sent_at = current timestamp`. This is unchanged from v1 behavior.

**Step 7 — Emit Socket.io events:**

For each created `kot_batch`, emit a `KOT_SENT` Socket.io event via `emitToBranch` with the payload:

```json
{
  "order_id": 123,
  "kot_batch_id": 456,
  "kitchen_id": 2,
  "table_id": 5,
  "order_type": "DINE_IN",
  "items": [{ "item_name": "...", "variant_name": "...", "quantity": 1, "notes": "..." }],
  "branch_id": "uuid"
}
```

Each `KOT_SENT` event is emitted once per batch (once per kitchen). The kitchen display on the frontend filters incoming events by matching `kitchen_id` with the logged-in kitchen staff user's `kitchen_id`. Kitchen A's screen only reacts to events where `kitchen_id` matches Kitchen A's id.

**Step 8 — Return response:**

Return a success response listing all created batches:

```json
{
  "success": true,
  "kot_batches": [
    { "kot_batch_id": 456, "kitchen_id": 2, "kitchen_name": "Furnace Kitchen", "item_count": 2 },
    { "kot_batch_id": 457, "kitchen_id": 3, "kitchen_name": "Italian Station", "item_count": 1 }
  ]
}
```

---

## Part 8 — Kitchen Display Screen (Orders Module → KITCHEN Tab)

The existing KITCHEN tab in the Orders module must be updated to filter KOT batches based on the logged-in user's `kitchen_id`.

### 8.1 Kitchen Staff with Kitchen Assigned

When a Kitchen Staff user opens the KITCHEN tab:
- Fetch KOT batches using `GET /api/orders/kot-batches?kitchen_id=[logged_in_user.kitchen_id]`.
- Show only batches where `kot_batches.kitchen_id = user.kitchen_id`.
- Each KOT card shows only the items from that specific batch — not all items from the order. A single order may have generated multiple batches for different kitchens; this kitchen only sees its own batch.
- The KOT card header shows: Order Type, Table name (or customer reference for takeaway/delivery), KOT batch number, and timestamp. In multi-kitchen mode, also show a small kitchen name badge on the card so staff can confirm they are seeing the right kitchen's KOTs.

### 8.2 Kitchen Staff with No Kitchen Assigned

If a Kitchen Staff user's `kitchen_id` is NULL, show an empty state screen instead of any KOT batches. Display a centered message: "No kitchen assigned to your account. Please ask your admin to assign you to a kitchen from Business Configuration → Kitchen Management." Show a kitchen icon above the message. Do not show any KOT batches.

### 8.3 Non-Kitchen Staff Roles

For Admin, Manager, Cashier, and Waiter users who open the KITCHEN tab (if they have access), show a kitchen selector dropdown at the top of the tab listing all active kitchens for the branch. Selecting a kitchen shows that kitchen's KOT batches. This allows Admin and Manager to monitor any kitchen's display. Default selection: "All Kitchens" which shows all batches combined (the current v1 behavior). This ensures Admin and Manager retain full visibility.

### 8.4 Real-Time Updates

The KITCHEN tab already listens for `KOT_SENT` Socket.io events. Update the listener so that for Kitchen Staff users, only events where `event.kitchen_id === user.kitchen_id` trigger a new KOT card to appear. For Admin/Manager with "All Kitchens" selected, all `KOT_SENT` events trigger updates as before.

### 8.5 KOT Reprint

When a KOT batch is reprinted, the reprint goes to the same kitchen as the original batch. The `kitchen_id` is already stored on the `kot_batch` row. No changes are needed here — the reprint logic fetches the batch and its `kitchen_id` and emits to the correct kitchen. This behavior is automatic.

---

## Part 9 — KOT Print Layout Changes

The existing KOT thermal print layout (Section 8.2 of the TRD) must be updated to include the kitchen name when the branch mode is FLOOR_LOCKED or UNIVERSAL.

Add one new line to the KOT Header block immediately below the Order Type (DINE-IN / TAKEAWAY / DELIVERY) line:

**Kitchen: [Kitchen Name]** — centered, regular weight, same font size as the Order Type line.

In SINGULAR mode, this line is omitted entirely — the KOT layout remains unchanged from v1.

---

## Part 10 — API Endpoints

All endpoints use `branchContextMiddleware` and scope all queries to `req.branch.id`.

**GET /api/kitchens** — requires `ACCESS_SETTINGS`. Returns all kitchens for the active branch with `is_active` filter (default: all). Each kitchen row includes: id, name, mode, floor_id, floor_name (joined), is_active, assigned_staff_count (computed via count of users with kitchen_id = this id).

**GET /api/kitchens/config** — requires `ACCESS_SETTINGS`. Returns the `branch_kitchen_config` row for the active branch. If no row exists (fresh install before migration), returns `{ mode: 'SINGULAR' }` as default.

**PUT /api/kitchens/config** — requires `CAN_MANAGE_KITCHENS`. Accepts `{ mode }`. Updates `branch_kitchen_config.mode` and updates `mode` column on all kitchens rows for this branch. Creates audit log `KITCHEN_MODE_UPDATED`. Returns updated config.

**POST /api/kitchens** — requires `CAN_MANAGE_KITCHENS`. Accepts `{ name, floor_id? }`. Validates name is unique within branch. Validates `floor_id` is provided when mode is FLOOR_LOCKED. In SINGULAR mode, checks if a kitchen already exists — if yes, return 400: "Only one kitchen is allowed in Singular mode." Creates kitchen row. Creates audit log `KITCHEN_CREATED`. Returns created kitchen.

**PUT /api/kitchens/:id** — requires `CAN_MANAGE_KITCHENS`. Accepts `{ name?, floor_id? }`. Validates name uniqueness if changed. Creates audit log `KITCHEN_UPDATED`. Returns updated kitchen.

**DELETE /api/kitchens/:id** — requires `CAN_MANAGE_KITCHENS`. Validates zero historical `kot_batches` for this kitchen. Validates zero items assigned (`items.kitchen_id = id`). If either fails, return 400 with appropriate message. On pass, hard deletes. Creates audit log `KITCHEN_DELETED`.

**PUT /api/kitchens/:id/deactivate** — requires `CAN_MANAGE_KITCHENS`. Validates no active KOT batches (delivery_status not DELIVERED). Sets `is_active = 0`. Creates audit log `KITCHEN_DEACTIVATED`. Returns updated kitchen.

**PUT /api/kitchens/:id/reactivate** — requires `CAN_MANAGE_KITCHENS`. Sets `is_active = 1`. Creates audit log `KITCHEN_REACTIVATED`. Returns updated kitchen.

**POST /api/kitchens/:id/assign-staff** — requires `CAN_MANAGE_KITCHENS`. Accepts `{ user_ids: number[] }`. For each user_id: validates user exists, belongs to active branch, has Kitchen Staff role. If user already has a different `kitchen_id`, update it (effectively reassigning them). Sets `users.kitchen_id = this kitchen id` for all provided user_ids. For users previously assigned to this kitchen who are NOT in the provided array, set `users.kitchen_id = NULL` (deassigning them). This endpoint fully replaces the kitchen's staff assignment. Creates audit log `KITCHEN_STAFF_ASSIGNED`. Returns updated kitchen with new staff list.

**PUT /api/menu/items/:id** — this already exists. Ensure it accepts and stores `kitchen_id` in the update payload. No new endpoint needed. The existing auto-save flow handles it.

**PUT /api/menu/items/bulk-kitchen** — requires `ACCESS_MENU`. Accepts `{ item_ids: number[], kitchen_id: number }`. Validates kitchen belongs to active branch. Updates `kitchen_id` on all provided item_ids in one query. Creates audit log `BULK_KITCHEN_ASSIGNED` with affected count. Returns `{ updated_count }`.

**GET /api/orders/kot-batches** — requires `ACCESS_ORDERS`. Accepts `?kitchen_id=` filter. Returns active KOT batches for the branch, filtered by kitchen_id if provided. Joins with order details, table name, and batch items with item/variant names. Used by the kitchen display screen.

---

## Part 11 — Socket.io Events

Add the following new event types to the `sync_events` table and emit them via `emitToBranch` after every relevant server action:

**`KITCHEN_UPDATED`** — emitted after any kitchen create, update, deactivate, or delete action. Payload: `{ branch_id }`. All devices that have the Business Configuration or Menu module open refresh their kitchen data on receiving this event.

**`KOT_SENT`** — this event already exists. Update its payload to include `kitchen_id` as described in Part 7.7. All existing listeners for `KOT_SENT` must be updated to handle the new payload structure. Kitchen display screens filter this event by `kitchen_id`.

---

## Part 12 — Audit Logging

All new operations create `audit_log` entries with the active `branch_id`. Use the following action strings:

- `KITCHEN_CREATED` — when a new kitchen is created
- `KITCHEN_UPDATED` — when kitchen name or floor is changed
- `KITCHEN_DEACTIVATED` — when a kitchen is deactivated
- `KITCHEN_REACTIVATED` — when a kitchen is reactivated
- `KITCHEN_DELETED` — when a kitchen is permanently deleted
- `KITCHEN_MODE_UPDATED` — when the branch kitchen mode changes. Include old_mode and new_mode in the log entry.
- `KITCHEN_STAFF_ASSIGNED` — when staff are assigned/unassigned from a kitchen
- `ITEM_KITCHEN_ASSIGNED` — when a single item's kitchen assignment changes. Include item_id, old_kitchen_id, new_kitchen_id.
- `BULK_KITCHEN_ASSIGNED` — when bulk kitchen assignment runs. Include kitchen_id and affected item count.
- `STAFF_KITCHEN_ASSIGNED` — when a staff member's kitchen assignment changes via Staff Management

---

## Part 13 — Migration Summary

The migration file must do all of the following in order, safely and idempotently:

1. Create the `kitchens` table with all indexes and constraints.
2. Create the `branch_kitchen_config` table.
3. Add `kitchen_id` column to `items` table as NULLABLE with no default.
4. Add `kitchen_id` column to `users` table as NULLABLE with no default.
5. Add `kitchen_id` column to `kot_batches` table as NULLABLE with no default.
6. For each branch in the `branches` table, check if a `kitchens` row already exists for that branch. If not:
   a. Insert `branch_kitchen_config` row with `mode = 'SINGULAR'`.
   b. Insert one `kitchens` row with `name = 'Main Kitchen'`, `mode = 'SINGULAR'`, `floor_id = NULL`.
   c. Update all `kot_batches` for that branch to set `kitchen_id = new kitchen id`.
   d. Update all `users` in that branch who have a Kitchen Staff role (`role_key = 'KITCHEN_STAFF'`) to set `kitchen_id = new kitchen id`.
7. Add `CAN_MANAGE_KITCHENS` to the master permission set. For each existing branch, insert `role_permissions` rows granting this flag to Admin and Manager roles. Do not grant it to Waiter, Cashier, or Kitchen Staff roles.

---

## Part 14 — What Should Work After This Sprint

A fresh install or an existing branch starts in SINGULAR mode with one Main Kitchen. The KITCHEN tab and all KOT flows work exactly as before with no visible changes to staff. Everything is backward compatible.

An admin opens Business Configuration, scrolls to Kitchen Management, and sees the SINGULAR mode selected with one Main Kitchen card. They switch to UNIVERSAL mode, confirm the modal warning, and the mode updates. A yellow banner appears saying how many items need kitchen assignment.

The admin clicks "Add Kitchen" and creates "Furnace Kitchen" and "Italian Station." They open the Menu module, see the kitchen assignment field on each item card, and assign items accordingly. The yellow banner count decreases as items are assigned. When all items are assigned the banner disappears.

The admin returns to Business Configuration, opens the Furnace Kitchen card's three-dot menu, clicks Assign Staff, selects two Kitchen Staff users, and saves. Those users now have `kitchen_id` pointing to Furnace Kitchen.

A waiter creates an order with a pizza (assigned to Furnace Kitchen) and a pasta (assigned to Italian Station). When the waiter opens the Add to List modal and taps Send KOT, the server creates two `kot_batches` — one for Furnace Kitchen and one for Italian Station. Two separate `KOT_SENT` events are emitted with their respective `kitchen_id` values.

On the Furnace Kitchen tablet, the Kitchen Staff user sees only the pizza KOT card. On the Italian Station tablet, the staff sees only the pasta card. Neither kitchen sees the other's items.

If the waiter tries to send a KOT for an item with no kitchen assigned, the system blocks it and shows which items are unassigned.

In FLOOR_LOCKED mode, tables on Floor 1 send KOTs only to kitchens assigned to Floor 1. Takeaway/delivery orders bypass floor checking and use item assignment only.

---

## Part 15 — Rules and Constraints

- The kitchen mode is a branch-level setting. All kitchens in a branch share the same mode. There is no per-kitchen mode override.
- In SINGULAR mode, only one kitchen can exist per branch. Creating a second kitchen is blocked at the API layer.
- Kitchen assignment on items is stored in the database regardless of the current mode. If the admin switches from UNIVERSAL back to SINGULAR, the assignments are preserved and will be restored if the admin switches back.
- A Kitchen Staff user can only be assigned to one kitchen at a time. Assigning them to a new kitchen automatically clears their previous assignment.
- KOT routing validation (unassigned items, floor mismatch) happens entirely on the server. The frontend shows the error message but the server independently validates on every request.
- The `kot_batches.kitchen_id` is set at creation time and is immutable. Reprint, retry, and delivery status updates never change `kitchen_id`.
- Deleting a kitchen is permanently blocked if it has any historical `kot_batches` records. Deactivation is always available as an alternative.
- Do not modify billing, receipt generation, stock deduction, order lifecycle, menu item creation, analytics, branch management, attendance, loyalty, suppliers, purchase orders, reservations, merge tables, transfer tables, or any Sprint 1 through 27 feature beyond what is explicitly described above.
