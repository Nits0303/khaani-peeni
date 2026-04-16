# Sprint 7 — Menu Module: Categories, Items, Variants & Modifiers
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 7. Sprints 1 through 6 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, and notification bell are all working.

In this sprint your job is to build the Menu module. This is one of the most important modules in the entire application because it is the single source of truth for everything that can be sold, how it is priced, what modifiers are available, and how stock is tracked. The Orders module, Billing module, Stock module, and Analytics module all depend entirely on the data and rules established in the Menu module.

The Menu module has two distinct interfaces that must both be built in this sprint. The first is the Admin-facing Menu Management interface, which is what this sprint focuses on — the page accessible from the sidebar where the Admin creates and manages categories, items, variants, and modifiers. The second is the POS-facing menu view used by waiters during order creation, which is built in Sprint 9 as part of the Orders module. In this sprint you are building only the Admin-facing management interface.

Read this entire prompt carefully before writing anything. The Menu module has many interlocking rules about availability, deletion, incomplete states, and auto-save behavior that must all be implemented precisely.

---

## Menu Module Access Control

The Menu page is only accessible to users with the ACCESS_MENU permission. According to the default permission matrix, only the Admin role has this permission. Use the ProtectedRoute component from Sprint 3 to enforce this. Non-Admin users who navigate to /menu see the Access Denied screen.

---

## Menu Page Layout

The Menu page uses a two-panel layout that fills the full content area to the right of the sidebar and below the top bar.

The left panel is a fixed-width vertical list showing all categories. Use the card background color for this panel. The panel has a header area at the top showing the label "Categories" in the yellow color and a small plus icon button on the right side of the header to trigger adding a new category.

The right panel occupies the remaining space and shows all items belonging to the currently selected category. It uses the page background color. The top of the right panel shows the selected category name as a heading in the yellow color and an item count in muted text, for example "12 items". Below the heading, show a search input for filtering items within the selected category. Below the search input, show the item cards. At the bottom of the right panel, show an Add Item button using the accent color.

If no category is selected yet (on first load before any category exists), show a centered empty state in the right panel: "Select a category to view its items" in muted text.

---

## Left Panel — Category List

Each category in the left panel is displayed as a clickable row. The row shows the category name on the left and two reorder buttons (an up arrow and a down arrow) on the right side, followed by a soft-disable toggle.

The currently selected category is highlighted with the accent color as a left border and a slightly lighter background fill. Inactive items use the muted text color. On hover, rows brighten slightly.

Soft-disabled categories appear in the list with reduced opacity and a "Disabled" label in muted text appended after the category name. They are always visible to the Admin regardless of their disabled state.

The up arrow button is disabled (greyed out and non-clickable) for the first category in the list. The down arrow button is disabled for the last category. Clicking either reorder button immediately reorders the category in the list and auto-saves the new sort_order values without requiring any confirmation or save button press. Show a brief "Saving…" indicator in the panel header during the save and "Saved" on completion.

Each category row also has a kebab menu icon (three dots) on the far right that reveals two actions on click: Edit Name and Disable or Enable depending on the current state. These trigger the flows described below.

When the first category is loaded on page mount, automatically select it and load its items in the right panel.

### Adding a Category

When the plus icon button in the category panel header is clicked, a new empty row appears at the bottom of the category list in an editable inline state. Show a text input directly in the row with a placeholder "Category name…" and auto-focus it. The input has a small confirm button (checkmark icon) and a cancel button (X icon) beside it.

If the user types a name and clicks confirm or presses Enter, validate that the name is not empty and not a duplicate of an existing category name. If valid, call POST /api/menu/categories. On success, the new category appears in the list and is automatically selected, loading an empty right panel for it. Show a success toast: "Category created."

If the user clicks cancel or presses Escape without entering a name, discard the new row silently. If the user clicks away from the inline input without confirming, also discard the row silently.

### Editing a Category Name

When Edit Name is selected from the kebab menu, the category row becomes inline-editable in the same way as adding — the name becomes a text input pre-filled with the current name, with confirm and cancel buttons. On confirm, call PUT /api/menu/categories/:id. On success, update the name in the list and show a success toast: "Category updated."

### Disabling and Enabling a Category

When Disable is selected from the kebab menu, show the ConfirmationModal with title "Disable Category", description "This category and all its items will be hidden from the POS ordering screen. Staff will not be able to add any of these items to new orders. All existing orders and historical records are unaffected.", and the standard Confirm button. On confirm, call PUT /api/menu/categories/:id with is_active set to 0. On success, update the category row to show the Disabled label with reduced opacity. Show a success toast: "Category disabled."

When Enable is selected from the kebab menu for a disabled category, show the ConfirmationModal with title "Enable Category", description "This category will become visible again in the POS ordering screen.", and the standard Confirm button. On confirm, call PUT /api/menu/categories/:id with is_active set to 1. On success, update the category row to active state. Show a success toast: "Category enabled."

When a disabled category is re-enabled, all items within it retain their individual previous states — items that were active before the category was disabled return to active, and items that were individually disabled remain disabled. The category re-enable does not blanket-enable all children. This logic is handled server-side.

### Category Deletion

Category deletion is handled through the kebab menu only when the category is empty (has no items). If the category has items, the Delete option does not appear in the kebab menu at all. If somehow a delete is attempted on a category with items, the API must reject it.

When Delete is selected from the kebab menu for an empty category, show the ConfirmationModal with title "Delete Category", description "This category is empty and will be permanently deleted.", and the destructive Confirm button. On confirm, call DELETE /api/menu/categories/:id. On success, remove the category from the list. If the deleted category was selected, auto-select the first remaining category or show the empty state if none remain. Show a success toast: "Category deleted."

---

## Right Panel — Item Cards

Items are displayed in the right panel as a vertical stack of cards. Each card uses the card background color. Only one card can be expanded at a time — expanding a new card collapses the previously expanded one.

### Collapsed Item Card

Each collapsed card shows the following elements in a single horizontal row:

An availability toggle (ToggleSwitch) on the left. When on, the item is active and visible in the POS. When off, the item is disabled and hidden from the POS.

The item name in white primary text, bold, taking up the most horizontal space.

Below the item name on the same card, show the variant summary in muted text: if the item has one variant, show the single price, for example "₹150". If the item has multiple variants, show the price range, for example "₹120 – ₹220 · 3 variants". Use the currency symbol from the Zustand settings cache.

If the item has an incomplete state (defined below), show a small warning indicator — an orange dot or warning icon — next to the item name. On hover over this indicator, show a tooltip with the reason.

An expand/collapse chevron icon button on the right. Clicking anywhere on the collapsed card except the availability toggle and the action buttons expands the card.

### Expanded Item Card

When a card is expanded, it reveals four sections below the collapsed summary row. These sections are always visible when the card is expanded. Do not hide any section behind additional tabs or accordions.

#### Section A — Variants

Show the section heading "Variants" in the yellow color.

Display all variants for this item as inline-editable rows. Each variant row contains:

A drag handle icon on the far left for reordering variants within the item.

The variant name as an inline TextInput. The field auto-saves on blur (focus leaving the field) after a 500ms debounce. While saving, show a subtle "Saving…" label inline. On save success, show a brief "Saved" label. On save failure, show a red error toast.

The variant price as an inline NumberInput with the currency symbol prefix. Same auto-save behavior as the name.

An availability toggle for this specific variant.

A "Configure Recipe" text button or icon button. Clicking this opens the Recipe Configuration modal (built in Sprint 8). For this sprint, the button exists but clicking it can show a placeholder modal saying "Recipe configuration coming in the next sprint."

A warning indicator if the variant has no recipe configured: show a small text label "No recipe — stock tracking disabled" in the yellow color directly below the variant name field. This warning is shown when has_recipe is 0 on the variant.

A delete icon button on the far right.

Below all variant rows, show a "+ Add Variant" button in the accent color text style (not a filled button). Clicking it appends a new inline-editable variant row at the bottom of the list with empty fields and auto-focus on the name field.

The up and down reorder buttons or drag-and-drop on variants must auto-save the new sort_order values immediately.

#### Section B — Modifiers

Show the section heading "Modifiers" in the yellow color.

Display all modifiers for this item as inline-editable rows. Each modifier row contains:

The modifier name as an inline TextInput with auto-save on blur.

The modifier price as an inline NumberInput with the currency symbol prefix and auto-save on blur. Show helper text below the field: "0 = free" in muted text.

An availability toggle for this modifier.

An "Edit Ingredients" text button that opens the Modifier Ingredient Mapping modal (built in Sprint 8). For this sprint, the button exists but shows a placeholder modal.

A delete icon button.

Below all modifier rows, show a "+ Add Modifier" button in the accent color text style. Clicking it appends a new inline-editable modifier row with auto-focus.

#### Section C — Item-Level Fields

Show two toggles using the ToggleSwitch component with descriptive labels.

The first toggle is labeled "Taxable Item" with helper text below it: "GST will be applied to this item at the configured rate." The toggle reflects the is_taxable field. It auto-saves immediately on toggle change — no save button needed, no debounce. Show "Saving…" and "Saved" inline feedback beside the toggle.

The second toggle is labeled "Show in Menu" with helper text below it: "When off, this item is used for internal stock tracking only and is never shown to staff in the POS ordering screen." The toggle reflects the show_in_menu field. Same immediate auto-save behavior.

#### Section D — Item Actions

Show a single destructive action link or button at the bottom of the expanded card in the red color: "Delete Item". Clicking it triggers the item deletion flow described below.

### Item Incomplete States

An item is considered incomplete in the following two scenarios. Both scenarios must be handled identically — the item is visible to Admin in the Menu module but hidden from the POS ordering screen.

Scenario one: the item has no variants at all. Show the warning indicator on the collapsed card with the tooltip message "No variants added — not visible in POS."

Scenario two: the item has variants but none of them are currently active (all variants have is_active = 0). Show the warning indicator with the tooltip message "No active variants — not visible in POS."

In the expanded card's Variants section, if no variants exist, show the empty state message "No variants added — not visible in POS" in the yellow color above the "+ Add Variant" button.

If variants exist but none are active, show the message "No active variants — not visible in POS" in the yellow color.

### Adding an Item

When the Add Item button at the bottom of the right panel is clicked, a new collapsed card appears at the bottom of the item list in an editable state. The card shows an inline TextInput for the item name with placeholder "Item name…" and auto-focus, with a confirm button and a cancel button beside it, similar to the category add flow.

On confirm, validate the name is not empty. Call POST /api/menu/items with the category_id of the currently selected category and the item name. The new item is created with default values: is_taxable = 1, show_in_menu = 1, is_active = 1, no variants yet. On success, the new item card appears in the list in its collapsed state showing the incomplete warning since it has no variants. Show a success toast: "Item created. Add at least one variant to make it visible in the POS."

### Item Availability Toggle

When the availability toggle on a collapsed item card is clicked, call PUT /api/menu/items/:id with is_active set to the new value. No auto-save debounce needed here since it is a direct toggle — call immediately. On success, update the card appearance. If the item is toggled off, it gets reduced opacity on the card. On failure, revert the toggle to its previous state and show an error toast.

When an item is toggled off (is_active = 0), all its variants are effectively unavailable in the POS regardless of their individual toggle state. Show a note on the expanded card when the item is disabled: "Item is disabled — all variants are hidden from POS regardless of their individual settings" in the yellow color.

### Editing Variant Name or Price (Auto-Save)

Every inline field in the Variants section auto-saves on blur after a 500ms debounce. This means:

The user clicks into a variant name field, edits the name, then clicks away or tabs to the next field. After 500ms of no further changes, the system calls PUT /api/menu/variants/:id with the new name. While the save is pending, show "Saving…" in small muted text beside the field. On success, show "Saved" briefly then fade it out. On failure, show an error toast and revert the field to the last saved value.

Same behavior for variant price and modifier name and modifier price fields.

If the user edits multiple fields quickly, each field's debounce timer is independent. Each field auto-saves separately.

### Variant Availability Toggle

When a variant's availability toggle is clicked, call PUT /api/menu/variants/:id with is_active set to the new value immediately (no debounce). Update the incomplete state indicator on the collapsed card accordingly if toggling off the last active variant.

### Adding a Variant

When "+ Add Variant" is clicked inside the expanded Variants section, a new inline-editable row is added at the bottom with auto-focus on the name field. The row has a name TextInput and a price NumberInput. Both are required before the variant can be saved.

Show an inline Save button (checkmark icon) and a Cancel button (X icon) beside the new row. This new variant row does not auto-save on blur — it uses explicit save because it is a new record that requires both name and price to be valid before insertion.

On save, validate name is not empty, price is greater than 0, and the variant name is unique within this item. Call POST /api/menu/items/:id/variants. On success, add the new variant row to the list and clear the incomplete warning if this was the first variant added. Show a success toast: "Variant added."

On cancel, remove the new row silently.

### Variant Deletion

When the delete icon is clicked on a variant row, the system checks whether this variant has been used in any order or historical receipt. This check is done server-side when the DELETE /api/menu/variants/:id endpoint is called.

If the variant has no references in any orders or receipts, the API performs a hard delete and returns a success response. The frontend removes the variant row from the list immediately.

If the variant exists in historical orders or receipts, the API performs a soft delete (sets is_active = 0) and returns a response indicating this. The frontend updates the variant row to show it as disabled rather than removing it from the admin view.

Before calling the API, show the ConfirmationModal with title "Delete Variant", description "Are you sure you want to delete this variant? If it has been used in any orders, it will be disabled instead of permanently deleted.", and the destructive Confirm button.

On success (either hard or soft delete), show a success toast. If soft deleted, the toast says "Variant disabled — it has been used in past orders and cannot be permanently deleted."

### Adding a Modifier

When "+ Add Modifier" is clicked inside the Modifiers section, a new inline-editable row is added with auto-focus on the name field. The row has a name TextInput and a price NumberInput with default 0. Show an explicit inline Save button and Cancel button.

On save, validate name is not empty. Price can be 0 (free modifier). Call POST /api/menu/items/:id/modifiers. On success, add the modifier row to the list. Show a success toast: "Modifier added."

### Modifier Deletion

When the delete icon is clicked on a modifier row, show the ConfirmationModal with title "Delete Modifier", description "Are you sure you want to delete this modifier? If it has been used in any orders, it will be disabled instead of permanently deleted.", and the destructive Confirm button.

On confirm, call DELETE /api/menu/modifiers/:id. If the modifier has been used in orders, the API performs a soft delete. If unused, hard delete. Show appropriate toast matching the variant deletion pattern.

### Item Deletion

When "Delete Item" is clicked in Section D of the expanded card, call DELETE /api/menu/items/:id. The API applies the same hard vs soft delete logic as variants — if the item's variants have been referenced in any orders or receipts, only soft disable is performed.

Before calling the API, show the ConfirmationModal with title "Delete Item", description "Are you sure you want to delete this item? If it has been used in any orders, it will be disabled and hidden from the POS instead of permanently deleted.", and the destructive Confirm button.

On success, remove the item card from the right panel (for hard delete) or update it to show as disabled (for soft delete). Show appropriate success toast.

### Item Search Within Category

The search input at the top of the right panel filters the visible item cards within the currently selected category. Filtering is client-side (the items for the selected category are already loaded) and is debounced at 300ms. Search matches against the item name case-insensitively. Non-matching items are hidden from the panel during search. Show a "No items match your search" empty state if no items match.

Clearing the search input restores all items for the selected category.

---

## Bulk Operations

Place a Bulk Operations section or dropdown button at the top right of the right panel, next to the search input. This button is only visible when the selected category has at least one item.

When clicked, show a dropdown with two options: Bulk Availability Toggle and Bulk Price Update.

### Bulk Availability Toggle

Selecting this option enters a selection mode. Each item card in the panel shows a checkbox on its left edge. A selection toolbar appears at the top of the right panel showing the count of selected items and two buttons: Enable Selected and Disable Selected. A Cancel button exits selection mode without changes.

The Admin selects items by clicking their checkboxes. All items can be selected using a Select All checkbox in the toolbar.

When Enable Selected or Disable Selected is clicked, show the ConfirmationModal with title "Bulk Update Availability", description showing the count of items that will be affected, and the standard Confirm button. On confirm, call PUT /api/menu/items/bulk-toggle with the array of selected item ids and the desired active state.

On success, update all affected item cards immediately. Show a success toast: "X items updated." Exit selection mode.

### Bulk Price Update

Selecting this option opens a modal with the title "Bulk Price Update". The modal has a SelectInput for the update type: Percentage Increase, Percentage Decrease, or Flat Amount Increase. A NumberInput for the value. A preview showing an example: "A variant currently priced at ₹100 will become ₹X after this update."

Below the type and value fields, show the list of items in the currently selected category with checkboxes so the Admin can choose which items to include. All items are pre-selected by default.

A Confirm Update button. Before executing, show the ConfirmationModal with title "Bulk Price Update", description showing the update type, value, and count of affected items, and the standard Confirm button.

On confirm, call PUT /api/menu/items/bulk-price with the selected item ids, update type, and value. On success, refresh the affected item cards to show updated prices. Show a success toast: "Prices updated for X items." This bulk price update must be recorded in the audit log on the server side with user_id, timestamp, update type, value, and the count of affected items.

---

## Audit Logging for Menu Changes

Every meaningful change in the Menu module must create an audit_log entry. A change is meaningful only when the final saved value differs from the previously stored value. Logging intermediate keystrokes is not required — only the final committed value matters.

Log the following actions: CATEGORY_CREATED, CATEGORY_UPDATED, CATEGORY_DISABLED, CATEGORY_ENABLED, CATEGORY_DELETED, ITEM_CREATED, ITEM_UPDATED, ITEM_DISABLED, ITEM_ENABLED, ITEM_DELETED, VARIANT_CREATED, VARIANT_UPDATED, VARIANT_PRICE_CHANGED, VARIANT_DISABLED, VARIANT_ENABLED, VARIANT_DELETED, MODIFIER_CREATED, MODIFIER_UPDATED, MODIFIER_DELETED, BULK_AVAILABILITY_TOGGLE, BULK_PRICE_UPDATE.

For VARIANT_PRICE_CHANGED specifically, always store the old price and new price in the old_value and new_value JSON fields of the audit log. This is critical for financial auditing.

---

## Socket.io Event for Menu Changes

Every time any menu entity is created, updated, deleted, enabled, or disabled, the server must emit a MENU_CHANGED Socket.io event to all connected clients using the emitToAll utility function from Sprint 6. The event payload should include the entity_type (category, item, variant, or modifier), the entity_id, and the change_type (CREATED, UPDATED, DELETED, ENABLED, DISABLED).

On the frontend, listening to the MENU_CHANGED event is not required in this sprint — the POS data cache invalidation that uses this event is implemented in Sprint 8. For now, just make sure the server emits it correctly.

---

## API Endpoints for This Sprint

**GET /api/menu/categories** — requires ACCESS_MENU permission. Returns all categories ordered by sort_order including their item count (active items only) and their is_active status.

**POST /api/menu/categories** — requires ACCESS_MENU permission. Accepts name. Validates uniqueness. Sets sort_order to the current maximum sort_order plus 1. Creates audit log entry. Returns the created category.

**PUT /api/menu/categories/:id** — requires ACCESS_MENU permission. Accepts name and/or is_active. For is_active changes, if enabling, restores all child items to their individual previous states (do not blanket-enable). If disabling, marks the category as inactive. Creates audit log entry. Returns the updated category.

**PUT /api/menu/categories/reorder** — requires ACCESS_MENU permission. Accepts an ordered array of category ids. Updates sort_order for each category to match the submitted order. Creates a single audit log entry for the reorder action.

**DELETE /api/menu/categories/:id** — requires ACCESS_MENU permission. Checks that the category has no items (active or inactive). If items exist, returns a 409 error. If empty, hard deletes. Creates audit log entry.

**GET /api/menu/items** — requires ACCESS_MENU permission. Accepts query parameters: category_id (required), active_only (boolean, default false for admin view). Returns all items for the category including their variants and modifiers. For each item, include the incomplete state flag and reason.

**POST /api/menu/items** — requires ACCESS_MENU permission. Accepts category_id and name. Creates item with defaults. Creates audit log entry. Returns the created item.

**PUT /api/menu/items/:id** — requires ACCESS_MENU permission. Accepts name, is_taxable, show_in_menu, is_active, sort_order. Partial update. Creates audit log entry. Emits MENU_CHANGED event. Returns the updated item.

**DELETE /api/menu/items/:id** — requires ACCESS_MENU permission. Checks if any variant of this item exists in order_items. If yes, soft delete (is_active = 0). If no, hard delete. Creates audit log entry. Emits MENU_CHANGED event.

**POST /api/menu/items/:id/variants** — requires ACCESS_MENU permission. Accepts name, price (stored times 100). Validates price greater than 0. Validates variant name uniqueness within item. Creates audit log entry. Returns the created variant.

**PUT /api/menu/variants/:id** — requires ACCESS_MENU permission. Accepts name, price, is_active, sort_order. Partial update. For price changes, records old and new price in audit log. Emits MENU_CHANGED event. Returns the updated variant.

**DELETE /api/menu/variants/:id** — requires ACCESS_MENU permission. Checks if this variant exists in order_items. If yes, soft delete. If no, hard delete. Creates audit log entry. Emits MENU_CHANGED event. Returns a response indicating whether hard or soft delete was performed.

**POST /api/menu/items/:id/modifiers** — requires ACCESS_MENU permission. Accepts name, price (default 0, stored times 100). Creates audit log entry. Returns the created modifier.

**PUT /api/menu/modifiers/:id** — requires ACCESS_MENU permission. Accepts name, price, is_active. Partial update. Creates audit log entry. Emits MENU_CHANGED event. Returns the updated modifier.

**DELETE /api/menu/modifiers/:id** — requires ACCESS_MENU permission. Checks if this modifier exists in order_item_modifiers. If yes, soft delete. If no, hard delete. Creates audit log entry. Returns the result.

**PUT /api/menu/items/bulk-toggle** — requires ACCESS_MENU permission. Accepts item_ids array and active boolean. Updates is_active for all specified items in a single transaction. Creates a single bulk audit log entry. Emits MENU_CHANGED event for each affected item. Returns the count of updated items.

**PUT /api/menu/items/bulk-price** — requires ACCESS_MENU permission. Accepts item_ids array, type (PERCENTAGE_INCREASE, PERCENTAGE_DECREASE, or FLAT_INCREASE), and value. Calculates new prices for all variants of specified items. Updates all variant prices in a single transaction. Records old and new prices per variant in the audit log. Emits MENU_CHANGED for each affected item. Returns the count of updated variants.

---

## Empty States

Handle these empty states explicitly throughout the Menu module:

No categories exist at all: show a centered empty state in both panels with a large icon, the message "No categories yet. Create your first category to get started.", and a prominent Create Category button using the accent color.

A category exists but has no items: show in the right panel "No items in this category. Add your first item." with an Add Item button.

A category is selected but all its items are filtered out by search: show "No items match your search."

An item exists but has no variants: show in the expanded Variants section "No variants added — this item is not visible in POS."

An item has variants but none are active: show "No active variants — this item is not visible in POS."

---

## What the App Should Look Like After This Sprint

When the Admin navigates to the Menu page via the sidebar, they see the two-panel layout. If no categories exist, the empty state is shown. After creating a category, it appears in the left panel and is automatically selected.

Adding items to the selected category shows them as cards in the right panel. Expanding an item card reveals the four sections. Adding variants to an item updates the price summary on the collapsed card. The incomplete warning disappears once a valid active variant exists.

The auto-save behavior works: editing a variant name or price, then clicking away, triggers a save after 500ms. The "Saving…" and "Saved" feedback appears inline.

Toggling item or variant availability updates the card appearance immediately. Bulk operations work for both availability toggle and price update.

Category reordering via up/down arrows auto-saves immediately. The first category always has the up arrow disabled and the last always has the down arrow disabled.

All deletion flows show the appropriate confirmation modals and apply hard vs soft delete based on order history references.

The MENU_CHANGED Socket.io event is emitted by the server after every menu change.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

Do not build the Recipe Configuration modal or the Modifier Ingredient Mapping modal in this sprint. Both modals exist as placeholders only. They are fully built in Sprint 8.

Do not build the POS-facing menu view used by waiters during order creation. That is built in Sprint 9 as part of the Orders module.

The auto-save debounce of 500ms applies to inline text and number field edits only. Toggle switches and reorder actions must save immediately without debounce.

The hard vs soft delete decision for items, variants, and modifiers must always be made on the server side. The frontend simply calls the delete endpoint and renders based on the response. Never implement this logic on the client side.

Every API endpoint in this sprint must use the auth middleware from Sprint 3 and check the ACCESS_MENU permission. No menu endpoint is publicly accessible.

The MENU_CHANGED Socket.io event must be emitted after every create, update, delete, enable, and disable action on any menu entity. This is the mechanism that future sprints use to invalidate the POS data cache across all connected devices.

Do not modify any Sprint 1 through 6 functionality except to add the new menu routes to the Express app's route registration.
