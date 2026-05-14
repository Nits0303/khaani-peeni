# Sprint 27 — Transfer Table
## Cursor-Ready Prompt

---

You are working on the khaani-peeni Restaurant POS desktop application. Sprints 1 through 26 are complete. Sprint 26 implemented the Merge Tables feature including the `merged_tables` table, `merged_table_members` table, `CAN_MERGE_TABLES` permission flag, the Merge Mode UX, the soft violet canvas color (`#C8B8E8`), the merged groups overlay card, and the unmerge flow from the order panel. All of that is already live and must not be touched.

This sprint implements the **Transfer Table** feature as a standalone addition that builds on the existing Merge Tables infrastructure where needed. It is purely additive. Nothing from any previous sprint is removed or broken. All features are branch-scoped using the branch_id architecture from Sprint 22 and follow the offline-first SQLite pattern throughout.

Read everything completely before writing a single line of code.

---

## Overview — Two Transfer Flows

This feature has exactly two outcomes depending on the destination table's state:

**Flow 1 — Simple Transfer (destination is empty):**
The staff moves an entire active order from a source table to an empty destination table. The source table is immediately freed (available). The destination table becomes occupied. The order ID, all items, and all KOT history are preserved exactly — nothing is recreated.

**Flow 2 — Order Merge Transfer (destination is occupied):**
The staff selects a source table with an active order and taps a destination table that also has an active order. A warning modal asks if they want to combine both orders. If confirmed, all items from the destination table's order are moved into the source table's order (source order is the master). Both tables then become a merged group following the existing Sprint 26 Merge Tables logic — violet color, shared order panel, unmerge option, auto-unmerge on billing.

---

## Part 1 — No New Database Tables

Sprint 26 already created `merged_tables` and `merged_table_members`. No new tables are needed for this sprint. The transfer operations use the existing orders table (`table_id` column update for Flow 1) and the existing `merged_tables` / `merged_table_members` tables (for Flow 2). No migration file is needed unless a new index is required — check the existing indexes from Sprint 26 before deciding.

---

## Part 2 — No New Permission Flag

Sprint 26 already added `CAN_MERGE_TABLES` and granted it to Admin, Manager, and Waiter. This same permission governs all Transfer Table actions. Do not add a new flag.

---

## Part 3 — Transfer Validation Rules

These rules are enforced at the API layer for both flows. The frontend shows appropriate messages but the server independently validates everything on every request.

1. The source table must belong to the active branch.
2. The source table must have exactly one active order (status PENDING, IN_PROCESS, or COMPLETED linked to that `table_id`).
3. The source table must **NOT** be part of an active merge group (check `merged_table_members` joined with `merged_tables` where `is_active = 1`). If it is, return 400: `"This table is part of a merge group and cannot be transferred individually. Please unmerge the tables first."`
4. Source and destination must be on the **same floor** (`floor_id` must match on both `restaurant_tables` rows). Return 400: `"Transfer is only allowed between tables on the same floor."`
5. **Reservation check on destination** — query the `reservations` table for any row where `table_id` matches the destination, `reservation_date` equals today (using outlet timezone from `outlet_config.timezone`), `status` is PENDING or CONFIRMED, and `start_time` is within the next 40 minutes from now. If found, block and return 400: `"[Table name] has a reservation within 40 minutes and cannot be used as a transfer destination."`
6. Destination must not be part of an active merge group. Return 400: `"The destination table is part of a merge group. Please unmerge it first before transferring to it."`

---

## Part 4 — API Endpoints

All endpoints use `branchContextMiddleware` and scope all queries to `req.branch.id`. Both require `CAN_MERGE_TABLES` permission.

### POST /api/tables/transfer

Body: `{ source_table_id: number, destination_table_id: number }`

Server logic:

- Run all Part 3 validation rules.
- Fetch the destination table's active order (any order with status PENDING, IN_PROCESS, or COMPLETED linked to `destination_table_id`).
- If **no active order on destination** → proceed with Simple Transfer (Flow 1).
- If **active order exists on destination** → return a 409 Conflict response so the frontend shows the merge confirmation modal. Make no database changes.

**Simple Transfer execution:**

- Fetch the active order linked to `source_table_id`.
- Run a single atomic SQL update: `UPDATE orders SET table_id = :destination_table_id WHERE id = :order_id AND branch_id = :branch_id`.
- No new order is created. The existing order_id is fully preserved. All `order_items`, `kot_batches`, `kot_batch_items`, and all sent KOT history remain completely unchanged.
- Create audit log entry `TABLE_TRANSFERRED` with fields: `old_table_id`, `new_table_id`, `order_id`, `branch_id`.
- Emit `TABLE_TRANSFERRED` Socket.io event via `emitToBranch` with payload `{ order_id, source_table_id, destination_table_id, branch_id }`.
- Return `{ success: true, order_id, source_table_id, destination_table_id }`.

**409 Conflict response body (occupied destination):**

```json
{
  "conflict": true,
  "source_table_id": 1,
  "source_table_name": "Table 1",
  "source_order_id": 101,
  "destination_table_id": 4,
  "destination_table_name": "Table 4",
  "destination_order_id": 205
}
```

No database changes are made when returning 409. The frontend uses this data to populate the merge warning modal.

---

### POST /api/tables/transfer-merge

Body: `{ source_table_id: number, destination_table_id: number }`

This endpoint is called only when the staff confirms they want to merge two occupied tables' orders during the transfer flow.

Server logic:

- Re-run all Part 3 validation rules from scratch (state may have changed since the 409 was issued). If validation fails, return the appropriate error — do not proceed.
- Fetch Order A (active order on `source_table_id`) — this is the master order.
- Fetch Order B (active order on `destination_table_id`) — this is the order being absorbed.
- **Move all items from Order B into Order A** inside a single SQLite transaction:
  - `UPDATE order_items SET order_id = :order_a_id WHERE order_id = :order_b_id`
  - `UPDATE kot_batches SET order_id = :order_a_id WHERE order_id = :order_b_id`
  - All `kot_batch_items` linked to those `kot_batches` are automatically correct since they reference `kot_batch_id`, not `order_id` directly.
  - KOT batch timestamps, `delivery_status`, `retry_count`, and all other fields are preserved exactly. No new KOT is sent to the kitchen. Items already in production stay in production.
- **Soft-cancel Order B**: `UPDATE orders SET status = 'CANCELLED', cancel_reason = 'Merged into Order #[order_a_id] via table transfer', cancelled_by = :requesting_user_id, cancelled_at = :now WHERE id = :order_b_id`. Order B is never hard-deleted — it is kept for audit purposes.
- **Create merge group**: Insert a `merged_tables` row with `anchor_table_id = source_table_id`, `order_id = order_a_id`, `is_active = 1`, `branch_id` from JWT. Insert `merged_table_members` rows for both `source_table_id` and `destination_table_id`.
- All of the above operations inside one SQLite transaction. If anything fails, roll back entirely and return 500.
- Create audit log entry `TABLE_TRANSFER_MERGED` with fields: `source_table_id`, `destination_table_id`, `master_order_id` (Order A's id), `absorbed_order_id` (Order B's id), `branch_id`.
- Emit `TABLE_TRANSFER_MERGED` Socket.io event via `emitToBranch` with payload `{ merge_id, table_ids: [source_table_id, destination_table_id], order_id: order_a_id, absorbed_order_id: order_b_id, branch_id }`.
- Return `{ merge_id, order_id: order_a_id, table_ids: [source_table_id, destination_table_id] }`.

---

## Part 5 — KOT Changes

In the existing KOT generation logic (`POST /api/orders/:id/kot`), no changes are needed for simple transfers — the order already has the updated `table_id` and the KOT header will show the new destination table name automatically.

For transfer-merged orders (Flow 2), after the merge the order belongs to a merge group. The existing Sprint 26 KOT logic already handles this — it checks for an active merge group on the order and sets the KOT header to `"Table A + B"` using all member table names. No additional changes are needed here.

---

## Part 6 — Canvas Visual Changes

### Simple Transfer (Flow 1)

When the `TABLE_TRANSFERRED` Socket.io event is received on any client:

- Find the Konva table node for `source_table_id` and update its fill to the available color (`#B2DFCF`) imperatively via `node.fill()`.
- Find the Konva table node for `destination_table_id` and update its fill to the occupied color (`#F4B8B8`) imperatively.
- Call `node.getLayer().batchDraw()` once after both updates.
- No full canvas re-render needed.

### Order Merge Transfer (Flow 2)

When the `TABLE_TRANSFER_MERGED` Socket.io event is received:

- Both `source_table_id` and `destination_table_id` nodes update to the merged violet color (`#C8B8E8`).
- Re-fetch `GET /api/tables/merge-groups` and update the merged groups overlay card to include the new group.
- Call `batchDraw()` once after both node updates.

Add both `TABLE_TRANSFERRED` and `TABLE_TRANSFER_MERGED` as Socket.io listeners in the Orders module canvas component alongside the existing `TABLES_MERGED` and `TABLES_UNMERGED` listeners from Sprint 26.

---

## Part 7 — Transfer Mode UX (Orders Module Top Bar)

### Transfer Table button

Add a `"Transfer Table"` button to the Orders module top bar, to the right of the existing `"Merge Tables"` button from Sprint 26. Only show it to users with `CAN_MERGE_TABLES` permission and only when the ALL sub-section canvas is visible. Use the `ArrowRightLeft` icon from lucide-react. Style it as an outlined button with the same violet border and icon color (`#C8B8E8`) used by the Merge Tables button.

The button is disabled when Merge Mode (Sprint 26) is active. Conversely, the Merge Tables button is disabled when Transfer Mode is active. Only one mode can be active at a time.

---

### Entering Transfer Mode

Clicking `"Transfer Table"` activates Transfer Mode:

- The button label changes to `"Exit Transfer Mode"` with the same outlined violet style.
- A yellow banner (`#F0D080`, dark text) appears below the floor tab bar: `"Transfer Mode — Tap the table you want to transfer."` A `"Cancel"` button sits at the right of the banner. Clicking Cancel exits Transfer Mode with no changes and resets all canvas state.
- The canvas waits for Step 1 (source selection).

---

### Step 1 — Select Source Table

The staff taps any occupied table on the canvas (pink-red or amber fill). Rules:

- Tables that are part of an active merge group cannot be selected as source. Tapping them shows a brief tooltip: `"Merged tables cannot be transferred individually."` and nothing else happens.
- Available, reserved, and banquet elements cannot be selected as source.
- Once a valid occupied table is tapped, it is marked as the source: show a 3px solid violet outline on the selected table shape and an arrow icon (`ArrowRight` from lucide-react, rendered as a small Konva Text or image overlay) at the top-right corner of the shape.
- The banner updates: `"Transfer Mode — Now tap the destination table for [Source Table Name]."` The Cancel button remains.

---

### Step 2 — Select Destination Table

The staff taps any other table on the canvas. Rules:

- The source table itself cannot be tapped as destination — ignore the tap.
- Tables on a different floor cannot be the destination. Since the canvas only shows one floor at a time this is naturally enforced, but validate on the API regardless.
- Tapping a table that belongs to an active merge group as destination is blocked. Show tooltip: `"This table is part of a merge group and cannot be a transfer destination."`

**If destination is available (empty, teal-green):**

Show a bottom confirmation panel (DOM element, not Konva) sliding up from the bottom of the canvas area:

- Title: `"Confirm Transfer"` in white 14px bold.
- Body: `"Move the order from [Source Table Name] to [Destination Table Name]? [Source Table Name] will be freed and [Destination Table Name] will become occupied."`
- Two buttons: `"Confirm Transfer"` in accent color (`#E87C6C`) and `"Cancel"` in muted style. Clicking Cancel dismisses the panel and returns to Step 1 with source still selected (staff can pick a different destination).

On `"Confirm Transfer"`: call `POST /api/tables/transfer`. On success: exit Transfer Mode entirely, dismiss the banner and panel, show success toast: `"Order transferred to [Destination Table Name] successfully."` Canvas updates via the `TABLE_TRANSFERRED` Socket.io event.

On API error: show the server error message as a red toast. Keep Transfer Mode active so the staff can retry or cancel.

**If destination is occupied (pink-red or amber):**

Show a warning modal (centered, not a bottom panel) with:

- Title: `"Table Already Occupied"` in white 14px bold.
- Body: `"[Destination Table Name] already has an active order. Do you want to merge [Source Table Name]'s order with [Destination Table Name]'s order into a single bill? All items from both tables will be combined. This cannot be undone."`
- Three buttons stacked vertically:
  1. `"Yes, Merge Orders"` — accent color (`#E87C6C`). Calls `POST /api/tables/transfer-merge`.
  2. `"Choose a Different Table"` — outlined muted style. Dismisses the modal and returns to Step 2 with the source table still selected, so the staff can tap a different destination.
  3. `"Cancel Transfer"` — muted text link style. Exits Transfer Mode entirely and resets all canvas state.

On `"Yes, Merge Orders"` success: exit Transfer Mode, dismiss the modal and banner, show success toast: `"Orders merged successfully. [Source Table Name] and [Destination Table Name] are now a merged group."` Canvas updates via the `TABLE_TRANSFER_MERGED` Socket.io event. The merged groups overlay card (Sprint 26) refreshes to show the new group.

On API error: show the server error message as a red toast. Keep the modal open so the staff can decide what to do.

---

## Part 8 — Shared Order Panel After Transfer-Merge

After a successful `POST /api/tables/transfer-merge`, the resulting merged group uses the existing Sprint 26 shared order panel with no modifications needed. Clicking either of the two violet tables on the canvas opens the shared order panel showing all combined items (Order A's original items + Order B's moved items). The order panel header shows `"Table A + B"` using both table names. The unmerge option (Sprint 26, Part 9) is available from the order panel exactly as before.

---

## Part 9 — Dashboard Live Table Grid

No changes needed. The Dashboard live table grid from Sprint 26 already shows merged tables individually in violet (`#C8B8E8`). Simple transferred tables will show as occupied on the source (freed → available) and destination (now occupied) automatically because the grid derives status from the orders table. No additional Dashboard changes are required.

---

## Part 10 — Audit Logging

All new operations create `audit_log` entries with the active `branch_id`. Use the following new action strings:

- `TABLE_TRANSFERRED` — when a simple transfer (Flow 1) completes. Include `old_table_id`, `new_table_id`, `order_id` in the log entry.
- `TABLE_TRANSFER_MERGED` — when a transfer-merge (Flow 2) completes. Include `source_table_id`, `destination_table_id`, `master_order_id`, `absorbed_order_id` in the log entry.

---

## Part 11 — Socket.io Events

Add the following two new event types to the `sync_events` table and emit them via `emitToBranch` after every relevant server action:

- `TABLE_TRANSFERRED` — payload: `{ order_id, source_table_id, destination_table_id, branch_id }`
- `TABLE_TRANSFER_MERGED` — payload: `{ merge_id, table_ids, order_id, absorbed_order_id, branch_id }`

Both the Orders module canvas and the Infrastructure module canvas (Sprint 21) listen for these two events alongside the existing `TABLES_MERGED` and `TABLES_UNMERGED` listeners. Update the canvas event handler to handle all four event types.

---

## Part 12 — Rules and Constraints

- Transfer is always for the **full order only**. Partial item transfer is not supported.
- A table that is part of an active merge group (Sprint 26) cannot be selected as a source for transfer. Staff must unmerge first. This is enforced at both UI and API layers.
- A table that is part of an active merge group cannot be selected as a destination either. Enforced at both layers.
- Cross-floor transfers are blocked at both the UI (canvas shows one floor at a time) and API (floor_id validation) levels.
- The destination table is always checked for upcoming reservations within 40 minutes before transfer is allowed. This is enforced at the API layer on every request — not just in the UI.
- For Flow 2 (Order Merge Transfer), Order A (source table's order) is always the master. Order B is soft-cancelled and its items are moved to Order A. The KOT history of both orders is preserved. No new KOT is sent to the kitchen.
- After a transfer-merge, the resulting merge group follows all existing Sprint 26 rules: auto-unmerge on billing, violet canvas color, shared order panel, unmerge option from order panel.
- Only one mode (Transfer Mode or Merge Mode from Sprint 26) can be active at a time. The buttons are mutually exclusive.
- Do not modify billing, receipt generation, stock deduction, menu management, analytics, branch management, attendance, loyalty, suppliers, purchase orders, reservations logic, or any Sprint 21–26 feature beyond what is explicitly described above.