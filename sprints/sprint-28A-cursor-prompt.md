# Sprint 28 — Improvement Prompt: Multi-Kitchen Routing Logic Refinement
## Cursor-Ready Prompt

---

You are working on the khaani-peeni Restaurant POS desktop application. Sprint 28 has already been implemented and introduced the Multi-Kitchen KOT Routing System with three modes: SINGULAR, FLOOR_LOCKED, and UNIVERSAL. This prompt is a refinement and improvement on top of that existing implementation. Do not revert or remove anything already built in Sprint 28. This prompt only modifies, corrects, and extends the existing logic.

Read everything completely before touching a single file. Every decision has been finalized and is described precisely below with examples wherever needed.

---

## Change 1 — Floor Assignment is Now Mandatory for All Kitchens in All Modes

### What changes

In Sprint 28, floor assignment was only required when the mode was FLOOR_LOCKED. This is now changed. Floor assignment is mandatory for every kitchen regardless of the routing mode — SINGULAR, FLOOR_LOCKED, or UNIVERSAL.

### Why this matters

When the admin switches from SINGULAR to FLOOR_LOCKED mode, the system needs to know which floor each kitchen belongs to. If floor assignments were not collected upfront, the admin would need to go back and assign floors to every kitchen manually before the switch could work. By collecting floor info at kitchen creation time, the mode switch becomes seamless and automatic.

### How it works

When creating a new kitchen (from Business Configuration → Kitchen Management → Add Kitchen), the Floor field is always shown and always required regardless of the current routing mode. The floor dropdown must only show floors that actually exist in the branch infrastructure (fetched from the `floors` table for the active branch). The admin cannot type a floor name manually — they must select from existing floors only.

The Main Kitchen (auto-created during migration and new branch creation) is automatically assigned to the Main Floor (the default floor created during Sprint 21 migration). This assignment happens in the migration with no admin prompt required.

When a new branch is created via Branch Management System (Sprint 22), the auto-created Main Kitchen is assigned to the Main Floor of that branch automatically. The admin is never prompted to assign a floor to the Main Kitchen.

### Database change

On the `kitchens` table, change the `floor_id` column from NULLABLE to NOT NULL. Run a migration that first assigns the Main Floor id to any existing kitchen rows where `floor_id` is currently NULL, then applies the NOT NULL constraint.

---

## Change 2 — Kitchens Can Be Created in SINGULAR Mode But Start as Inactive

### What changes

In Sprint 28, the API blocked creating a second kitchen when the mode was SINGULAR. This restriction is now removed.

### New behavior

The admin can create as many kitchens as they want even when the routing mode is SINGULAR. However, any kitchen created while the mode is SINGULAR is automatically saved with `is_active = 0` (inactive). The admin can configure everything about it — name, floor assignment — but it does not receive any KOTs until the mode is switched to FLOOR_LOCKED or UNIVERSAL.

When the admin creates a kitchen in SINGULAR mode, show an informational toast after saving: "Kitchen '[name]' created successfully. It will become active when you switch to Floor-Locked or Universal routing mode."

On the kitchen card in Business Configuration, inactive kitchens created while in SINGULAR mode show a subtle "Inactive — will activate on mode switch" label in muted text so the admin understands why it is inactive.

### API change

Remove the validation in `POST /api/kitchens` that blocked creation of a second kitchen in SINGULAR mode. Instead, when the mode is SINGULAR, automatically set `is_active = 0` on the newly created kitchen before inserting.

---

## Change 3 — Deactivated Kitchens Shown in Item Kitchen Assignment (Menu Module)

### What changes

In Sprint 28, the kitchen dropdown on item cards in the Menu module only showed active kitchens. This is now changed.

### New behavior

The kitchen assignment dropdown on each item card in the Menu module shows all kitchens for the branch — both active and inactive. Inactive kitchens are visually distinguished using muted/greyed-out text and a small "Inactive" badge beside the kitchen name. Active kitchens appear in normal white text.

When the admin assigns an item to an inactive kitchen, show an inline warning below the kitchen field: "This kitchen is currently inactive. KOTs for this item will follow the fallback kitchen until it is reactivated." This warning is informational only — the assignment is allowed and saved.

This is important because the admin may be planning ahead. For example, they are setting up a new kitchen that is not yet live. They want to assign items to it now so that when they activate it everything is ready.

---

## Change 4 — Deactivation Flow with Fallback Selection (Chain Handling)

### What changes

Sprint 28 had a simple deactivation flow. This is now completely replaced with the following refined flow.

### New deactivation flow

When the admin clicks Deactivate on a kitchen card's three-dot menu, instead of a simple confirmation modal, show a dedicated Deactivation Modal. This modal handles the fallback assignment for every kitchen that would be affected.

### Main Kitchen cannot be deactivated

The Main Kitchen (identified by `is_main = 1` on the kitchens table — add this column, default 0, set to 1 only for the auto-created Main Kitchen per branch) can never be deactivated. The Deactivate option in the three-dot menu of the Main Kitchen card is completely hidden. There is no way to deactivate the Main Kitchen through any UI flow. Enforce this at the API layer too — `PUT /api/kitchens/:id/deactivate` returns 400 if `kitchens.is_main = 1`.

### Database change

Add column `is_main` as INTEGER DEFAULT 0 to the `kitchens` table. In the migration, set `is_main = 1` on the auto-created Main Kitchen for every branch.

### The Deactivation Modal

When the admin clicks Deactivate on Kitchen C (which is not the Main Kitchen), open a modal titled "Deactivate [Kitchen Name]". The modal body explains: "Deactivating this kitchen will stop it from receiving KOTs. You need to decide what happens to the items currently assigned to this kitchen."

The modal shows two options as large selectable radio cards:

**Option 1 — Redirect KOTs to another kitchen:**
Label: "Redirect items to another kitchen." Description: "All items assigned to this kitchen will be temporarily redirected to the kitchen you select below. The items remain orderable. When you reactivate this kitchen, items automatically return here."
Below this option (visible only when selected): a SelectInput showing all currently active kitchens for the branch except the kitchen being deactivated. The admin selects one kitchen as the fallback.

**Option 2 — Disable items along with the kitchen:**
Label: "Disable items assigned to this kitchen." Description: "All menu items assigned to this kitchen will be hidden from the ordering screen and cannot be ordered until this kitchen is reactivated or items are reassigned."

A Confirm Deactivation button at the bottom of the modal. On confirm:
- If Option 1 selected: set `kitchens.is_active = 0`, set `kitchens.fallback_kitchen_id = selected kitchen id` on the kitchen being deactivated. Do NOT change `items.kitchen_id` — items retain their original kitchen assignment. The fallback is resolved at KOT routing time by checking `fallback_kitchen_id`.
- If Option 2 selected: set `kitchens.is_active = 0`, set `kitchens.fallback_kitchen_id = NULL`. Set `items.is_active = 0` for all items where `kitchen_id = this kitchen id`. These items disappear from the POS ordering screen.

Creates audit log `KITCHEN_DEACTIVATED` with option chosen and fallback_kitchen_id if applicable.
Emits `KITCHEN_UPDATED` Socket.io event so all devices refresh.

### Database change

Add column `fallback_kitchen_id` as INTEGER NULLABLE referencing kitchens.id to the `kitchens` table. Default NULL.

### Chain deactivation scenario (multiple kitchens deactivated)

Example: Branch has Main Kitchen (Floor 1), Kitchen B (Floor 2), Kitchen C (Floor 3). Admin deactivates Kitchen C with fallback set to Kitchen B. Later, admin wants to deactivate Kitchen B.

When the admin opens the Deactivation Modal for Kitchen B, the system detects that Kitchen C already has `fallback_kitchen_id = Kitchen B`. So the modal shows an additional notice at the top: "Note: Kitchen C is currently redirecting its KOTs to this kitchen. Deactivating Kitchen B will affect those redirections too."

The modal then shows the two options for Kitchen B as normal. But it also shows a sub-section below: "The following kitchens are currently redirecting to [Kitchen B] and will need new fallback assignments: Kitchen C." For each such kitchen listed, show a SelectInput asking where Kitchen C's KOTs should go now. The available options are all active kitchens except Kitchen B (since it is being deactivated).

In this example, the only active kitchen remaining will be Main Kitchen. So Kitchen C's fallback automatically updates to Main Kitchen. The system updates `kitchens.fallback_kitchen_id` for Kitchen C to point to Main Kitchen as part of the same deactivation transaction.

On confirm, all fallback reassignments and the deactivation of Kitchen B happen in a single SQLite transaction.

---

## Change 5 — Reactivation Flow

### What changes

Sprint 28 had a simple reactivation. This is now refined.

### New reactivation flow

When the admin clicks Reactivate on a deactivated kitchen card, show a small confirmation modal: "Reactivate [Kitchen Name]? Items and KOTs that were redirected to other kitchens will return to this kitchen automatically."

On confirm:
- Set `kitchens.is_active = 1`.
- Set `kitchens.fallback_kitchen_id = NULL` (clear the fallback — this kitchen is active again).
- If the kitchen was deactivated with Option 2 (items disabled): set `items.is_active = 1` for all items where `kitchen_id = this kitchen id` AND the item was active before deactivation. To know which items were active before, add a column `deactivated_with_kitchen` as INTEGER DEFAULT 0 to the `items` table. When Option 2 deactivation runs, set `deactivated_with_kitchen = 1` on all affected items. On reactivation, restore only items where `deactivated_with_kitchen = 1` and reset `deactivated_with_kitchen = 0`.
- Check if any other kitchens have `fallback_kitchen_id = this kitchen id` (meaning they were chained through this kitchen). These other kitchens should NOT automatically get their fallback cleared — they still point here as their fallback which is now correct since this kitchen is active again. No change needed for them.
- Creates audit log `KITCHEN_REACTIVATED`.
- Emits `KITCHEN_UPDATED` event.

### Database change

Add column `deactivated_with_kitchen` as INTEGER DEFAULT 0 to the `items` table. Default 0 for all existing rows.

---

## Change 6 — KOT Routing: Fallback Kitchen Resolution

### What changes

Sprint 28's routing logic only checked `items.kitchen_id` to find the target kitchen. Now the routing must also resolve fallback chains.

### New routing resolution logic

In the KOT routing logic (Step 1 of Part 7.3 in Sprint 28), after fetching `items.kitchen_id` for each item, add the following fallback resolution step before grouping items by kitchen:

For each item's resolved `kitchen_id`:
1. Fetch the `kitchens` row for that `kitchen_id`.
2. If `kitchens.is_active = 1` — use this kitchen as the target. Done.
3. If `kitchens.is_active = 0` — check `kitchens.fallback_kitchen_id`.
   - If `fallback_kitchen_id` is NOT NULL — use that kitchen as the target instead. This is the redirected kitchen.
   - If `fallback_kitchen_id` IS NULL — this means the kitchen was deactivated with Option 2 (items disabled). This item should not be orderable. Return 400 error: "Item '[item name]' is assigned to an inactive kitchen with no fallback. This item cannot be ordered currently."

After fallback resolution, group items by their **resolved** kitchen id (not their original `kitchen_id`). The `kot_batch` is created with the resolved kitchen id.

Example: Pizza is assigned to Kitchen C (Floor 3, inactive, fallback = Kitchen B). Pasta is assigned to Kitchen B (Floor 2, active). When KOT is sent, Pizza resolves to Kitchen B (via fallback). Pasta resolves to Kitchen B directly. Both items end up in the same `kot_batch` for Kitchen B.

### Floor validation in FLOOR_LOCKED mode with fallback

When mode is FLOOR_LOCKED and a fallback kitchen is used, the floor restriction is bypassed for that item. The fallback overrides the floor rule. So if a table on Floor 3 orders Pizza (assigned to Kitchen C on Floor 3, but Kitchen C is inactive with fallback to Kitchen B on Floor 2), the KOT goes to Kitchen B on Floor 2 without any floor mismatch error. Floor validation only applies when the item's kitchen is active and no fallback is involved.

---

## Change 7 — POS Ordering Screen: Item Visibility in FLOOR_LOCKED Mode

### What changes

Sprint 28 did not implement any ordering screen filtering. This is now added.

### New behavior

When the branch kitchen mode is FLOOR_LOCKED, the POS ordering screen (the menu view the waiter sees when taking an order) filters menu items based on the table's floor.

When a waiter opens an order for a table, the system knows `table.floor_id`. The POS menu data delivery (`GET /api/menu/pos-data`) must now accept an optional `floor_id` parameter. When `floor_id` is provided and the branch mode is FLOOR_LOCKED, the endpoint filters items as follows:

An item is shown on the ordering screen for this floor if ANY of the following conditions are true:
- The item's assigned kitchen (`items.kitchen_id`) has `kitchens.floor_id = the table's floor_id` AND that kitchen is active.
- The item's assigned kitchen is inactive BUT its fallback kitchen (`kitchens.fallback_kitchen_id`) belongs to a kitchen on the table's floor OR the fallback is the Main Kitchen.
- The item's assigned kitchen is inactive and the fallback is a kitchen on a different floor — in this case, still show the item because the KOT will be redirected and the item remains orderable.

In simpler terms: an item is hidden from the ordering screen ONLY when its assigned kitchen was deactivated with Option 2 (items disabled, `items.is_active = 0`). In all other cases the item is shown and orderable regardless of floor. The floor restriction in FLOOR_LOCKED mode means KOTs are routed to the correct floor's kitchen — it does NOT mean items from other floors are hidden. Items are hidden only when explicitly disabled.

When mode is UNIVERSAL or SINGULAR, `floor_id` parameter is ignored and all active items are returned as normal.

### Takeaway and Delivery orders

For takeaway and delivery orders there is no `table_id` and therefore no `floor_id`. In FLOOR_LOCKED mode, these orders receive the full menu with no floor filtering. Pass `floor_id = null` to the pos-data endpoint and return all active items.

---

## Change 8 — Mode Switching Logic: Complete Replacement

Sprint 28's mode switching logic was basic. This is now completely replaced with the following detailed logic.

### Blocking condition: No mode switch while orders are active

Before any mode switch is allowed, the server checks for active orders in the branch. Active means any order with status PENDING, IN_PROCESS, or COMPLETED (waiting to be billed). If any such orders exist, block the mode switch entirely and return 400.

The frontend shows a modal explaining: "There are [N] ongoing orders in this branch. Mode switching is not allowed while orders are active. You can cancel all ongoing orders to proceed, but note that cancelled orders will be soft-cancelled with reason 'Kitchen mode switched by admin' and will appear in order history. Would you like to cancel all ongoing orders and proceed with the mode switch?"

Two buttons: "Cancel All Orders and Switch Mode" and "Keep Orders Active." If the admin chooses to cancel all orders, the server soft-cancels every PENDING, IN_PROCESS, and COMPLETED order (sets status = CANCELLED, cancel_reason = 'Kitchen mode switched by admin', cancelled_by = requesting user id, cancelled_at = now) in a single transaction, then proceeds with the mode switch. Creates audit log entries for every cancelled order and a single `KITCHEN_MODE_SWITCHED` entry.

### Switching TO SINGULAR from FLOOR_LOCKED or UNIVERSAL

When the admin switches to SINGULAR mode, show a modal titled "Switch to Singular Mode" with this message: "Switching to Singular mode will deactivate all kitchens except the Main Kitchen. You need to decide what happens to items assigned to those kitchens."

The modal shows two options as large radio cards:

**Option 1 — Redirect all KOTs to Main Kitchen:**
"All items assigned to non-main kitchens will have their KOTs redirected to the Main Kitchen. Items remain visible and orderable."

**Option 2 — Disable items along with their kitchens:**
"All items assigned to non-main kitchens will be disabled and hidden from the ordering screen."

On confirm, in a single SQLite transaction:
- Update `branch_kitchen_config.mode = 'SINGULAR'`.
- For every kitchen in the branch where `is_main = 0` AND `is_active = 1`:
  - Set `is_active = 0`.
  - Set `deactivated_by_mode_switch = 1` (the existing flag from Sprint 28).
  - If Option 1: set `fallback_kitchen_id = Main Kitchen id`.
  - If Option 2: set `fallback_kitchen_id = NULL`. Set `items.is_active = 0` and `items.deactivated_with_kitchen = 1` for all items where `kitchen_id = this kitchen id`.
- Kitchens that were already inactive before this switch (manually deactivated or created while in SINGULAR mode) are left completely untouched — their `deactivated_by_mode_switch` stays 0.

Creates audit log `KITCHEN_MODE_UPDATED` with old_mode, new_mode, and the option chosen.
Emits `KITCHEN_UPDATED` event.

### Switching FROM SINGULAR to FLOOR_LOCKED or UNIVERSAL

When the admin switches away from SINGULAR mode, in a single SQLite transaction:
- Update `branch_kitchen_config.mode = new mode`.
- For every kitchen where `deactivated_by_mode_switch = 1`:
  - Set `is_active = 1`.
  - Set `deactivated_by_mode_switch = 0`.
  - Set `fallback_kitchen_id = NULL`.
  - If this kitchen was deactivated with Option 2 (items were disabled): restore items where `deactivated_with_kitchen = 1` by setting `items.is_active = 1` and `items.deactivated_with_kitchen = 0`.
- Kitchens where `deactivated_by_mode_switch = 0` are not touched — they remain in whatever state they were in.

After the switch, if the new mode is FLOOR_LOCKED or UNIVERSAL and any active items still have `kitchen_id = NULL`, show the yellow warning banner (from Sprint 28 Change 4.1) listing how many items need kitchen assignment.

Creates audit log `KITCHEN_MODE_UPDATED`.
Emits `KITCHEN_UPDATED` event.

### Switching between FLOOR_LOCKED and UNIVERSAL

This is a simple mode update. No kitchen activation or deactivation occurs. No item visibility changes. Simply update `branch_kitchen_config.mode`. Show the standard ConfirmationModal. Creates audit log. Emits event.

---

## Change 9 — Additional Database Columns Summary

The following columns must be added via a new Drizzle migration on top of Sprint 28's migration:

**On `kitchens` table:**
- `is_main` as INTEGER DEFAULT 0 — set to 1 only for the auto-created Main Kitchen per branch.
- `fallback_kitchen_id` as INTEGER NULLABLE referencing kitchens.id — the kitchen to redirect KOTs to when this kitchen is inactive.
- `deactivated_by_mode_switch` as INTEGER DEFAULT 0 — 1 means this kitchen was auto-deactivated when switching to SINGULAR mode.

**On `items` table:**
- `deactivated_with_kitchen` as INTEGER DEFAULT 0 — 1 means this item was disabled as part of a kitchen deactivation (Option 2) and should be restored when that kitchen is reactivated.

**On `kitchens` table — change:**
- Change `floor_id` from NULLABLE to NOT NULL. Migration must first set `floor_id = Main Floor id` for any rows where `floor_id` is currently NULL, then apply the NOT NULL constraint.

---

## Change 10 — Updated API Endpoints

### PUT /api/kitchens/config (updated)

Now includes the full mode switch logic described in Change 8. Accepts `{ mode, option? }` where `option` is either `REDIRECT` or `DISABLE_ITEMS` (required only when switching TO SINGULAR). Validates no active orders before proceeding. Returns updated config.

### POST /api/kitchens (updated)

Remove the SINGULAR mode block. When mode is SINGULAR, auto-set `is_active = 0` on the new kitchen. Floor assignment (`floor_id`) is now always required. Validate `floor_id` exists in the `floors` table for the active branch.

### PUT /api/kitchens/:id/deactivate (replaced)

This endpoint is replaced by the new deactivation modal flow. New endpoint accepts:
`{ option: 'REDIRECT' | 'DISABLE_ITEMS', fallback_kitchen_id?: number }`.
Validates `fallback_kitchen_id` is provided when option is REDIRECT.
Validates `fallback_kitchen_id` is not the same as the kitchen being deactivated.
Validates the target fallback kitchen is active.
Validates `is_main = 0` on the kitchen being deactivated — blocks deactivation of Main Kitchen.
Handles chain fallback reassignment for other kitchens pointing to this one (described in Change 4).
All updates in single transaction. Returns updated kitchen.

### GET /api/menu/pos-data (updated)

Now accepts optional `floor_id` query parameter. When provided and branch mode is FLOOR_LOCKED, applies item filtering as described in Change 7. When not provided or mode is not FLOOR_LOCKED, returns all active items as before.

### GET /api/kitchens/:id/check-deactivation-impact (new)

Requires `CAN_MANAGE_KITCHENS`. Returns information needed to render the Deactivation Modal:
- `affected_items_count` — number of items assigned to this kitchen.
- `chained_kitchens` — array of other kitchen names that have `fallback_kitchen_id = this kitchen id` (these will need fallback reassignment).
- `available_fallback_kitchens` — list of all currently active kitchens except this one (shown in the fallback SelectInput).

---

## Change 11 — Audit Log Additions

Add the following new audit log action strings (in addition to existing Sprint 28 ones):

- `KITCHEN_MODE_SWITCHED_WITH_ORDER_CANCELLATION` — when admin cancels ongoing orders to proceed with mode switch. Include cancelled_order_count.
- `KITCHEN_FALLBACK_ASSIGNED` — when fallback_kitchen_id is set during deactivation.
- `KITCHEN_CHAIN_FALLBACK_UPDATED` — when another kitchen's fallback is updated as part of a chain deactivation scenario.
- `ITEMS_DEACTIVATED_WITH_KITCHEN` — when items are disabled as part of Option 2 deactivation. Include kitchen_id and item_count.
- `ITEMS_RESTORED_WITH_KITCHEN` — when items are restored on kitchen reactivation. Include kitchen_id and item_count.

---

## Change 12 — What Should Work After This Improvement

### Scenario 1 — Floor assignment during kitchen creation

Admin is in SINGULAR mode. They create a new kitchen "Italian Station" and must select a floor from the existing floors list. The kitchen is saved as inactive. The kitchen card shows "Inactive — will activate on mode switch." Admin switches to FLOOR_LOCKED mode. Italian Station automatically becomes active and is already linked to its floor. No manual floor assignment needed.

### Scenario 2 — Chain deactivation

Branch has Main Kitchen (Floor 1, active), Kitchen B (Floor 2, active), Kitchen C (Floor 3, active, fallback = none). Admin deactivates Kitchen C, selects Redirect, picks Kitchen B as fallback. Now `Kitchen C.fallback_kitchen_id = Kitchen B`. Admin then deactivates Kitchen B. The modal shows: "Kitchen C is currently redirecting to Kitchen B. Where should Kitchen C's KOTs go now?" Admin selects Main Kitchen. On confirm: Kitchen B deactivates with fallback = Main Kitchen, Kitchen C's fallback updates to Main Kitchen. All in one transaction.

### Scenario 3 — Switching to SINGULAR

Branch in UNIVERSAL mode with Main Kitchen, Kitchen B, Kitchen C. Admin switches to SINGULAR, selects Option 1 (Redirect). Kitchen B and C are auto-deactivated with `deactivated_by_mode_switch = 1` and `fallback_kitchen_id = Main Kitchen`. All items remain visible. All KOTs go to Main Kitchen. Admin switches back to FLOOR_LOCKED. Kitchen B and C are automatically reactivated, `deactivated_by_mode_switch` resets to 0, fallbacks clear. Everything returns to how it was.

### Scenario 4 — Floor-based ordering screen

Branch in FLOOR_LOCKED mode. Floor 1 has Main Kitchen (Starters, Salads assigned). Floor 2 has Kitchen B (Pasta, Pizza). A waiter opens an order for Table 5 on Floor 2. The POS ordering screen shows Pasta and Pizza (Kitchen B on Floor 2). Starters and Salads are not shown. Kitchen B gets deactivated with fallback to Main Kitchen. Table 5 on Floor 2 now sees Pasta and Pizza again (still shown because fallback exists). KOTs for Pasta and Pizza go to Main Kitchen. Table 5 staff can order normally.

### Scenario 5 — Mode switch blocked by active orders

Admin tries to switch from FLOOR_LOCKED to UNIVERSAL. There are 3 active orders. Modal appears: "3 ongoing orders exist. Cancel all and switch?" Admin confirms. 3 orders soft-cancelled with reason "Kitchen mode switched by admin." Mode switches to UNIVERSAL. All devices update via Socket.io event.

---

## Rules and Constraints

- Main Kitchen (`is_main = 1`) can never be deactivated through any UI or API path.
- Every kitchen must have a `floor_id` assigned. The API rejects kitchen creation without `floor_id`.
- Floor options shown in kitchen creation/edit are always fetched live from the `floors` table — no hardcoded values.
- `fallback_kitchen_id` must always point to an active kitchen at the time of deactivation. The API validates this.
- A kitchen cannot have `fallback_kitchen_id` pointing to itself.
- Item visibility on the POS ordering screen is controlled by `items.is_active` only. In FLOOR_LOCKED mode, items are not filtered by floor — they are only hidden when `is_active = 0`. KOT routing handles the floor logic, not item visibility.
- `deactivated_by_mode_switch` and `deactivated_with_kitchen` are internal flags never shown in any UI.
- All mode switches, deactivations, and reactivations that affect multiple rows must happen in a single SQLite transaction. Partial updates are never allowed.
- Do not modify billing, receipt generation, stock deduction, order lifecycle beyond the soft-cancel described above, analytics, branch management, attendance, loyalty, suppliers, purchase orders, reservations, merge tables, transfer tables, or any Sprint 1 through 27 feature beyond what is explicitly described above.
