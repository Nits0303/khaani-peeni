# Sprint 26 — Merge Tables Feature
## Cursor-Ready Prompt

---

You are working on the khaani-peeni Restaurant POS desktop application. Sprints 1 through 25 are complete. This sprint implements the **Merge Tables** feature. It is purely additive — nothing from any previous sprint is removed or broken. All features are branch-scoped using the branch_id architecture from Sprint 22 and follow the offline-first SQLite pattern established throughout the project.

Read everything completely before writing a single line of code.

---

## Part 1 — Database Schema

Create a new Drizzle migration file (next in sequence after Sprint 25's last migration). This migration creates the following two tables.

### Table: merged_tables

Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` as TEXT NOT NULL referencing branches.id, `anchor_table_id` as INTEGER NOT NULL referencing restaurant_tables.id (used internally as the order owner — never exposed in the UI), `order_id` as INTEGER NOT NULL referencing orders.id, `is_active` as INTEGER DEFAULT 1, `created_at`.

Add index `idx_merged_tables_order` on `(order_id)`.
Add index `idx_merged_tables_branch` on `(branch_id, is_active)`.

### Table: merged_table_members

Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `merge_id` as INTEGER NOT NULL referencing merged_tables.id ON DELETE CASCADE, `table_id` as INTEGER NOT NULL referencing restaurant_tables.id.

Add UNIQUE constraint on `(merge_id, table_id)`.
Add index `idx_merged_members_table` on `(table_id)`.

---

## Part 2 — Permission Flag

Add a new permission flag `CAN_MERGE_TABLES` to the master permission set in the codebase. Update the role seeding logic so that:

- **Admin** — granted
- **Manager** — granted
- **Waiter** — granted
- **Cashier** — NOT granted
- **Kitchen Staff** — NOT granted

Seed this flag for all existing branches via the migration and ensure new branch creation (Sprint 22 BMS) also seeds it correctly for all five default roles.

---

## Part 3 — Merge Validation Rules

These rules are enforced strictly at the API layer. The frontend shows appropriate messages but the server independently validates everything.

1. All selected tables must belong to the active branch.
2. All selected tables must be on the **same floor** (`floor_id` must match). Cross-floor merges return 400: `"Tables must be on the same floor to merge."`
3. All selected tables must have **no active order** — no order with status PENDING, IN_PROCESS, or COMPLETED linked to that `table_id`. Return 400: `"Only tables without active orders can be merged."`
4. **Reservation check** — for each selected table, query the `reservations` table for any row where `table_id` matches, `reservation_date` equals today (using outlet timezone from `outlet_config.timezone`), `status` is in PENDING or CONFIRMED, and `start_time` is within the next 40 minutes from now. If any such reservation exists, **block the merge entirely** and return 400: `"Table [name] has a reservation within 40 minutes and cannot be merged."`
5. Minimum 2 tables must be selected to create a new merge group.
6. A table that already belongs to an active `merged_table_members` row can be selected — this is the **extend flow** described in Part 5. Handle it separately from a new merge.

---

## Part 4 — API Endpoints

All endpoints use `branchContextMiddleware` and scope all queries to `req.branch.id`.

### POST /api/tables/merge

Requires `CAN_MERGE_TABLES` permission.

Body: `{ table_ids: number[] }`

Server logic:

- Run all Part 3 validations.
- Check if any of the submitted `table_ids` already belongs to an active merge group (query `merged_table_members` joined with `merged_tables` where `is_active = 1`). If yes, reject with 400: `"One or more selected tables already belong to a merge group. Use the extend endpoint to add tables to an existing group."`
- For a new merge: create a new order (`order_type = DINE_IN`, `status = PENDING`, `table_id = table_ids[0]`, `branch_id` from JWT, `created_by` from JWT). Insert a `merged_tables` row with `anchor_table_id = table_ids[0]`, `order_id = new order id`, `is_active = 1`, `branch_id` from JWT. Insert one `merged_table_members` row per table in `table_ids`. All inserts happen in a single SQLite transaction.
- Create audit log entry `TABLES_MERGED` with `branch_id` from JWT.
- Emit `TABLES_MERGED` Socket.io event via `emitToBranch` with payload `{ merge_id, table_ids, order_id, branch_id }`.
- Return `{ merge_id, order_id, table_ids }`.

### POST /api/tables/merge/:mergeId/extend

Requires `CAN_MERGE_TABLES` permission.

Body: `{ table_id: number }`

Server logic:

- Validate the merge group exists, belongs to the active branch, and `is_active = 1`.
- Run all Part 3 validations for the new `table_id` only (not occupied, no reservation within 40 mins, same floor as the existing group's anchor table).
- Validate the `table_id` is not already a member of any active merge group.
- Insert a new `merged_table_members` row for `(merge_id, table_id)`.
- Create audit log entry `TABLE_MERGE_EXTENDED`.
- Emit `TABLES_MERGED` Socket.io event (same payload structure, include the updated full `table_ids` list for this merge group).
- Return the updated merge group with all current member table ids.

### POST /api/tables/unmerge

Requires `CAN_MERGE_TABLES` permission.

Body: `{ merge_id: number, table_id?: number }`

Server logic:

- If `table_id` is provided: remove only that table from the group (delete the `merged_table_members` row). If removing it leaves only 1 table in the group, dissolve the entire group (set `merged_tables.is_active = 0`).
- If `table_id` is not provided: dissolve the entire group (set `merged_tables.is_active = 0`, which cascades to members).
- Do not delete the linked `order` — it remains active and is now associated only with the anchor table going forward. If the group is fully dissolved and the order has no items, delete the order too. If the order has items, keep it linked to the anchor table as a normal single-table order.
- Create audit log entry `TABLES_UNMERGED`.
- Emit `TABLES_UNMERGED` Socket.io event via `emitToBranch` with payload `{ merge_id, affected_table_ids, branch_id }`.
- Return `{ success: true }`.

### GET /api/tables/merge-groups

Requires `ACCESS_ORDERS` permission.

Returns all active merge groups for the active branch. Each group includes: `merge_id`, `order_id`, `table_ids` (array of all member table ids), `table_names` (array of table display names for UI), `created_at`. Used to populate the merged groups overlay card on the canvas and to determine canvas table colors.

---

## Part 5 — Auto-Unmerge on Billing Completion

In the existing `POST /api/orders/:id/bill` endpoint (Sprint 12), after the receipt is successfully generated and the transaction commits, add a non-blocking cleanup step:

Check if the order being billed has an active `merged_tables` row (`WHERE order_id = :id AND is_active = 1`). If yes, set `merged_tables.is_active = 0` for that row. This effectively dissolves the merge group automatically when billing completes. Emit `TABLES_UNMERGED` Socket.io event with the affected table ids so all devices update their canvas immediately.

---

## Part 6 — KOT Changes

In the existing KOT generation logic (`POST /api/orders/:id/kot`), when the order belongs to a merge group (check `merged_tables` for `order_id = :id AND is_active = 1`), fetch all member table names from `merged_table_members` joined with `restaurant_tables`. Set the KOT header table reference to `"Table A + B + C"` (comma-separated names joined by ` + `). If the order does not belong to a merge group, the KOT header is unchanged from the existing behaviour.

---

## Part 7 — Canvas Visual Changes (Orders Module)

The Orders module canvas (Sprint 21, Part 6) must reflect merge group state in real time.

### Table color for merged tables

Tables that belong to an active merge group must render with a **soft violet fill color: `#C8B8E8`**. Use this as a new status color in the canvas table color determination logic. The color priority order from Sprint 25 is updated as follows:

Occupied (pink-red `#F4B8B8`) > Billing Pending (amber `#F9E0A0`) > Reserved (lavender `#D4C8F0`) > **Merged (soft violet `#C8B8E8`)** > Available (teal-green `#B2DFCF`).

The table card inside the shape shows the table name on line 1 and "Merged" as the status label on line 2 using the existing label style.

Chair icon color for merged tables: use `#7A60A8` (a darker violet shade).

### Merged Groups Overlay Card

Add a persistent overlay card anchored to the **top-right corner of the Konva canvas area** (not the page — inside the canvas bounds, inset 16px from the top-right edge). This card is a DOM element positioned absolutely over the canvas using CSS, not a Konva node. It must not interfere with canvas pan or zoom interactions.

The card is only visible when at least one active merge group exists for the current floor being viewed.

Card visual style: use the app's card background color (`--bg-card: #3C393C`), rounded corners (8px), a subtle border using the violet color (`#C8B8E8` at 40% opacity), padding 12px, min-width 160px, max-width 220px. Title: "Merged Groups" in 11px muted text (`--fg-muted: #BBBBBB`) at the top of the card.

Below the title, list each active merge group as one row. Each row is numbered and shows the table names joined by commas. Example:

```
1.  T1, T2, T3
2.  T5, T6
```

Use 12px white text for the group rows. Each row has a small violet dot (`#C8B8E8`) as a bullet before the number.

Clicking a row in this card opens the shared order panel for that merge group (same behaviour as clicking any merged table on the canvas).

If no merge groups exist, the card is hidden entirely — do not show an empty card.

### Real-time updates

The canvas already listens for Socket.io events. Add listeners for `TABLES_MERGED` and `TABLES_UNMERGED` events. On receiving either event:

- Re-fetch `GET /api/tables/merge-groups` for the active branch.
- Update the Konva table node fill colors imperatively (find nodes by `table_id`, call `node.fill()` and `node.getLayer().batchDraw()`) without a full canvas re-render.
- Update the merged groups overlay card React state to reflect the new group list.

---

## Part 8 — Merge Mode UX (Orders Module)

### Merge Mode Button

Add a "Merge Tables" button to the Orders module top bar, to the right of the existing "New Takeaway" and "New Delivery" action buttons. Only show this button to users who have the `CAN_MERGE_TABLES` permission. Use a table-merge or link icon from lucide-react (e.g. `GitMerge` or `Link2`). Style it as an outlined button (not filled) using the violet color (`#C8B8E8`) as the border and icon color.

This button is only visible when the ALL sub-section is active and the canvas is showing.

### Entering Merge Mode

Clicking "Merge Tables" activates Merge Mode. When Merge Mode is active:

- Show a prominent banner below the floor tab bar with yellow background (`#F0D080`) and dark text: `"Merge Mode — Select 2 or more available tables on the same floor, then tap Confirm."` A "Cancel" button sits at the right of the banner. Clicking Cancel exits Merge Mode with no changes.
- The "Merge Tables" button changes its label to "Exit Merge Mode" with the same outlined violet style.
- The canvas enters selection mode. Clicking an available (teal-green) table toggles its selection. Selected tables show a **3px solid violet (`#C8B8E8`) outline** and a small checkmark overlay rendered as a Konva Text node in the top-right corner of the table shape.
- Clicking an occupied, reserved, or already-merged table in Merge Mode does nothing — show a brief shake animation or a tooltip on that table: `"This table cannot be selected."` Clicking a banquet does nothing.
- A selection counter updates in the banner: `"2 tables selected"`, `"3 tables selected"`, etc.

### Extending an Existing Merge Group

When Merge Mode is activated and the canvas already has one or more active merge groups visible, the flow has an additional first step:

Show a modal titled **"Merge Tables"** with two options presented as large selectable cards:

1. **"Start New Merge Group"** — proceeds to normal table selection on the canvas.
2. **"Add Table to Existing Group"** — shows a list of all active merge groups for the current floor (e.g. "Group 1: T1, T2" and "Group 2: T5, T6"). The user selects one group and taps Continue. The canvas then enters selection mode where only available (unoccupied, unreserved) tables are selectable. Selecting one table and confirming calls `POST /api/tables/merge/:mergeId/extend`.

If no active merge groups exist on the current floor, skip this modal entirely and go straight to table selection.

### Confirmation Step

After the staff selects 2 or more tables (for a new group), a confirmation panel slides up from the bottom of the canvas area (a DOM element, not Konva). It shows:

- Title: **"Confirm Merge"** in white, 14px bold.
- Body: `"Tables [T1], [T2], [T3] will be merged into a single order. A new order will be created for this group."` Use the actual table names.
- Two buttons: a **"Confirm Merge"** button using the accent color (`#E87C6C`) and a **"Cancel"** button in muted style.
- The panel is only shown when 2 or more tables are selected.

Clicking Confirm Merge calls `POST /api/tables/merge`. On success, exit Merge Mode, dismiss the banner and the confirmation panel, show a success toast: `"Tables merged successfully."`, and the canvas updates immediately via the `TABLES_MERGED` Socket.io event.

On API error, show the error message from the server response as a toast (e.g. the reservation conflict message) and keep Merge Mode active so the staff can adjust their selection.

---

## Part 9 — Shared Order Panel

When a staff member clicks any table that belongs to an active merge group (either on the canvas or from the merged groups overlay card), open the standard order panel/POS view for that merge group's shared order.

The order panel header must reflect the merge context. Where the panel normally shows the table name (e.g. "Table 3"), show the full merged group label: **"Table A + B + C"** using all member table names joined by ` + `.

All existing order panel functionality works as normal — adding items, sending KOT, viewing past items, generating the bill. There is no difference in behaviour from a regular single-table order except the header label and the KOT header (Part 6).

### Unmerge from Order Panel

Inside the order panel for a merged group, add an **"Unmerge"** option. Place it as a small text button or a menu item in the order panel's options/overflow menu (wherever other order-level actions like Cancel Order live). Only show this option to users with `CAN_MERGE_TABLES` permission.

Clicking "Unmerge" opens a modal titled **"Unmerge Tables"** with two options:

1. **"Remove one table from this group"** — shows a list of all member tables as selectable items. The staff picks one table and confirms. This calls `POST /api/tables/unmerge` with `{ merge_id, table_id }`. The removed table becomes available again on the canvas. If only one table remains in the group after removal, the group is dissolved and the order continues as a normal single-table order on the anchor table.

2. **"Dissolve entire group"** — shows a ConfirmationModal: `"This will unmerge all tables. The order will continue on [anchor table name]. Are you sure?"` On confirm, calls `POST /api/tables/unmerge` with `{ merge_id }` only (no `table_id`). All other tables are released as available. The order continues on the anchor table as a normal single-table order.

Both unmerge actions emit `TABLES_UNMERGED` and update the canvas in real time.

---

## Part 10 — Dashboard Live Table Grid

The Dashboard live table grid (Sprint 6, Section 5.2) shows color-coded table cards. For tables that belong to an active merge group, show them individually with the same **soft violet (`#C8B8E8`)** background color. No other change is needed — the grid does not show merge group boundaries or combined cards.

---

## Part 11 — Reservations Conflict Handling

The Reservations page (Sprint 25) allows staff to assign a specific table to a reservation. No changes are needed in the reservations UI. The protection is already enforced at the merge API layer (Part 3, rule 4) — if a table has an upcoming reservation within 40 minutes, the merge is blocked server-side and the staff sees the error message on the canvas after attempting to confirm.

---

## Part 12 — Audit Logging

All new operations create `audit_log` entries with the active `branch_id`. Use the following action strings:

- `TABLES_MERGED` — when a new merge group is created.
- `TABLE_MERGE_EXTENDED` — when a table is added to an existing group.
- `TABLES_UNMERGED` — when a group is dissolved or a table is removed.
- `TABLES_AUTO_UNMERGED` — when the merge group is dissolved automatically on billing completion (Part 5).

---

## Part 13 — Socket.io Events

Add the following event types to the `sync_events` table and emit them via `emitToBranch` after every relevant server action:

- `TABLES_MERGED` — payload: `{ merge_id, table_ids, order_id, branch_id }`
- `TABLES_UNMERGED` — payload: `{ merge_id, affected_table_ids, branch_id }`

Both the Orders module canvas and the Infrastructure module canvas (Sprint 21) listen for these events. On receiving them, update the affected table node colors imperatively and refresh the merged groups overlay card without a full canvas reload.

---

## Part 14 — Rules and Constraints

- The concept of a "primary" or "anchor" table is an internal implementation detail only. It is never shown or communicated to staff anywhere in the UI. All merged tables are treated as equals from the staff's perspective.
- Only empty tables (no active orders, no reservation in the next 40 minutes) can be included in a merge group. This is enforced at both the UI level (unavailable tables are not selectable in Merge Mode) and the API level (server rejects invalid tables).
- Cross-floor merges are blocked at both the UI and API levels.
- A table cannot belong to more than one active merge group simultaneously. Enforce this at the API layer.
- There is always exactly one shared order per merge group. All items added after merging go into this single order. There is no split-bill functionality — billing always produces a single receipt for the entire group.
- The merge groups overlay card (Part 7) only shows groups whose member tables are on the currently visible floor tab. If the user switches to a different floor, the card updates to show only groups on that floor.
- Do not modify billing, receipt generation, stock deduction, KOT print layout (only the header table label changes as described in Part 6), menu management, analytics, branch management, attendance, loyalty, suppliers, purchase orders, or any Sprint 21–25 feature beyond what is explicitly described above.