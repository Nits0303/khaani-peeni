# Sprint 8 — Menu Module: Recipe Configuration & POS Data Delivery
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 8. Sprints 1 through 7 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, and the Menu module's category, item, variant, and modifier management are all working.

In this sprint your job is to complete the Menu module by building two things. The first is the Recipe Configuration modal and the Modifier Ingredient Mapping modal — the two placeholders that were left in Sprint 7. The second is the optimized POS data delivery endpoint that serves the active menu to the Orders module and caches it in memory for fast access. After this sprint the Menu module is fully complete end to end.

Read this entire prompt carefully before writing anything. Recipe configuration is the foundation of the entire stock deduction system. Every rule about how ingredients are mapped to variants and modifiers must be implemented precisely because the Stock module built in Sprint 14 depends on this data being structured correctly.

---

## Recipe Configuration Modal

The Recipe Configuration modal is opened by clicking the "Configure Recipe" button on a variant row inside the expanded item card in the Menu module. This button was built as a placeholder in Sprint 7. In this sprint you are replacing that placeholder with the real modal.

### Purpose

A recipe defines which raw ingredients are consumed and in what quantities when one unit of a specific variant is sold and the order is completed. For example, a Pizza Large variant might consume 200 grams of cheese, 150 grams of flour, and 30 ml of tomato sauce. When an order containing one Pizza Large is billed, the stock system automatically deducts those exact quantities from the respective ingredient stocks.

If a variant has no recipe configured, no stock deduction happens for that variant when it is sold. The variant can still be sold normally — absence of a recipe simply means stock is not tracked for it.

### Modal Layout

The modal uses the modal background color and has the title "Configure Recipe" at the top. Below the title show the item name and variant name in muted text as a subtitle so the Admin always knows which variant they are configuring, for example "Pizza · Large".

The modal is divided into two vertical sections. The left section is the ingredient search and selection area. The right section is the current recipe list showing all ingredients already added to this variant's recipe.

The modal has a fixed height that allows both sections to be visible without the modal taking over the entire screen. Both sections should be independently scrollable if their content overflows.

At the bottom of the modal, show two buttons: a Cancel button on the left and a Save Recipe button on the right using the accent color. The Save Recipe button uses explicit save — changes are staged inside the modal and only committed to the database when Save Recipe is clicked.

### Left Section — Ingredient Search

Show a search input at the top of the left section with the placeholder "Search ingredients…". As the user types, filter the master ingredient list from the Stock module. The ingredient list is fetched from the server when the modal opens — call GET /api/stock/ingredients to get the full ingredients list. Cache this list in the modal's local state so subsequent searches filter client-side without additional API calls.

Display the filtered ingredient results as a scrollable list below the search input. Each ingredient row in the results list shows the ingredient name and its unit of measurement in muted text beside the name, for example "Cheese · grams" or "Tomato Sauce · ml".

Ingredients that are already in the current recipe (already added to the right section) should appear in the results list but with a different visual state — slightly reduced opacity and a checkmark icon indicating they are already added. Clicking them again when already added does nothing.

Clicking an ingredient row that is not yet in the recipe adds it to the right section (the recipe list) immediately with a default quantity of 1. The ingredient row in the search results updates to the already-added visual state.

If no ingredients exist in the Stock module at all, show the empty state message inside the left section: "No ingredients available. Please add ingredients in the Stock module first." with a note that ingredients are managed in the Stock section of the sidebar. Do not show any search input in this empty state — just the message.

If the search input has text but no ingredients match, show "No ingredients match your search." below the input.

### Right Section — Recipe List

The recipe list shows all ingredients currently staged in this recipe along with their quantities. This list represents the current working state of the recipe including both previously saved ingredients (loaded when the modal opens) and newly added ingredients in this session.

Each row in the recipe list shows:

The ingredient name in white primary text.

The quantity as an inline NumberInput. The unit label is shown to the right of the quantity input as read-only text, for example "200 grams" or "150 ml" or "3 pcs". The minimum value for quantity is 0.01. The quantity must be greater than zero — if the user sets it to 0 or leaves it empty, show an inline red error below the field.

A remove button (X icon) on the far right. Clicking it removes the ingredient from the recipe list and restores its available state in the left search section.

If the recipe list is empty (no ingredients have been added), show the empty state message in muted text: "No ingredients added yet. Search and select ingredients on the left to build the recipe."

### Loading the Existing Recipe

When the Recipe Configuration modal opens for a variant, immediately fetch the current recipe for that variant by calling GET /api/menu/variants/:id/recipe. Display the returned ingredients in the recipe list with their saved quantities pre-filled. The user can then modify quantities, add new ingredients, or remove existing ones. All of these changes are staged in the modal's local state and not saved to the database until Save Recipe is clicked.

### Saving the Recipe

When Save Recipe is clicked, validate that every ingredient in the recipe list has a quantity greater than 0. If any ingredient has an invalid quantity, highlight that row's quantity field in red and show an error toast: "All ingredient quantities must be greater than zero." Do not submit until all quantities are valid.

If all quantities are valid, call PUT /api/menu/variants/:id/recipe with the complete current recipe list — an array of objects each containing ingredient_id and quantity. This endpoint replaces the entire recipe for the variant in a single operation using a database transaction: delete all existing recipe_ingredients rows for this variant and insert fresh rows for the submitted list.

After a successful save, update the has_recipe flag on the variant to 1. This removes the "No recipe — stock tracking disabled" warning that was shown on the variant row in Sprint 7.

Close the modal and show a success toast: "Recipe saved successfully."

### Discarding Changes

If the user clicks Cancel or closes the modal without clicking Save Recipe, show the ConfirmationModal with title "Discard Recipe Changes", description "You have unsaved changes to this recipe. Are you sure you want to discard them?", and the destructive Confirm button. This confirmation should only appear if the user has actually made changes since the modal opened — if nothing has changed, close silently without asking.

To detect whether changes were made, compare the current staged state against the initial loaded state when deciding whether to show the discard confirmation.

---

## Sub-Recipe Support (Internal Items as Ingredients)

The recipe system supports a concept called sub-recipes. An internal item is a menu item that has show_in_menu set to 0 — it is never shown in the POS ordering screen and is never sold directly to customers. Examples are pre-made components like Pizza Dough, Tomato Base Sauce, or Marinade Mix that are prepared in batches in the kitchen.

These internal items can be added as ingredients in a sellable variant's recipe. For example, a Pizza Large variant's recipe can reference "Pizza Dough" as an ingredient with a quantity of 200 grams, where "Pizza Dough" is itself an internal menu item that has its own recipe of flour, yeast, and water.

In the Recipe Configuration modal's ingredient search, internal items from the Menu module should appear in the search results alongside regular stock ingredients. They are fetched separately and displayed in the results list with a distinct visual treatment — show a small tag or label "Internal Item" in the blue color next to their name so the Admin can distinguish them from raw ingredients.

Internal items added to a variant's recipe are stored in the recipe_ingredients table the same way as regular ingredients. However, they reference the internal item's stock rather than a raw ingredient's stock. The stock deduction logic in Sprint 14 will handle cascading this deduction correctly. For this sprint, just ensure that internal items can be found in the search and added to the recipe list with quantities.

To support this, the GET /api/menu/variants/:id/recipe endpoint and the ingredient search must return both regular stock ingredients and internal menu items. Create a combined search endpoint or modify the ingredient search to also query items where show_in_menu = 0 and is_active = 1.

---

## Modifier Ingredient Mapping Modal

The Modifier Ingredient Mapping modal is opened by clicking the "Edit Ingredients" button on a modifier row inside the expanded item card. This button was built as a placeholder in Sprint 7. In this sprint you are replacing that placeholder with the real modal.

### Purpose

Modifiers can optionally consume ingredients when applied to an order item. For example, an "Extra Cheese" modifier might consume 30 grams of cheese from stock. This mapping is optional — if a modifier has no ingredient mapping, it has no effect on stock when applied to an order.

### Modal Layout and Behavior

The Modifier Ingredient Mapping modal follows exactly the same layout and behavior as the Recipe Configuration modal with the following differences:

The modal title is "Configure Modifier Ingredients" and the subtitle shows the item name and modifier name, for example "Pizza · Extra Cheese".

The data is loaded from and saved to the modifier_ingredients table instead of the recipe_ingredients table.

Loading uses GET /api/menu/modifiers/:id/ingredients.

Saving uses PUT /api/menu/modifiers/:id/ingredients with the same complete-replacement transaction pattern as the recipe save.

The discard confirmation on cancel follows the same logic as the Recipe modal.

There is no has_recipe flag on modifiers — no warning indicator changes after saving modifier ingredients. The "Edit Ingredients" button simply shows the current ingredient count in muted text beside it after saving, for example "Edit Ingredients (2 mapped)" vs "Edit Ingredients" when none are mapped.

---

## POS Data Delivery Endpoint

The POS data delivery endpoint is the most performance-critical endpoint in the entire application. It is called every time a waiter opens the order creation screen to load the menu for browsing. It must return in under 200 milliseconds and it must always serve the current active menu state.

### What the Endpoint Returns

Create a GET endpoint at /api/menu/pos-data. This endpoint requires ACCESS_ORDERS permission because it is called by waiters and cashiers during order creation, not just by the Admin.

The endpoint returns a structured, nested JSON object representing the complete active menu ready for the POS ordering screen. The structure is: an array of active categories, each containing an array of active items with show_in_menu = 1, each containing an array of active variants, each item also containing an array of active modifiers.

Specifically include only:
- Categories where is_active = 1, ordered by sort_order ascending
- Items where is_active = 1 and show_in_menu = 1, belonging to each category, ordered by sort_order ascending
- Items that have at least one active variant — items with no active variants must be excluded from the POS data even if the item itself is active. These are the incomplete items.
- Variants where is_active = 1 for each item, ordered by sort_order ascending
- Modifiers where is_active = 1 for each item

For each variant in the response, include the id, name, price (in paise as integer), and has_recipe flag. For each item, include the id, name, is_taxable flag, show_in_menu flag, and the variants and modifiers arrays. For each category, include the id, name, sort_order, and the items array.

Do not include any disabled entities, any internal items, any items without active variants, or any sensitive fields like created_at or updated_at in the POS data response.

### In-Memory Caching

The POS data endpoint must use an in-memory cache to avoid hitting the database on every request. Implement the cache as follows:

On the first request to /api/menu/pos-data after the server starts, query the database and build the full nested response object. Store this object in a module-level variable in the server process memory. Record the timestamp of when the cache was last built.

On all subsequent requests, return the cached object directly without querying the database. This is what makes the response fast — it should be a simple in-memory object read, not a database query.

The cache must be invalidated and rebuilt whenever any menu entity changes. The MENU_CHANGED Socket.io event is already being emitted by the server after every menu change in Sprint 7. Add a server-side listener for this event (an internal listener within the same process, not a Socket.io client) that clears the cached POS data object. On the next request after invalidation, the cache is rebuilt from the database.

Expose a function called invalidatePosDataCache that can be called directly by any menu route handler after a change. Call this function at the end of every menu mutation endpoint in addition to emitting the MENU_CHANGED event. This dual approach (direct call and event) ensures the cache is always invalidated even if the event system has a timing edge case.

### Cache Status in API Response

Include a cache metadata object in the /api/menu/pos-data response. This metadata should contain a last_updated timestamp indicating when the cache was last rebuilt and a category_count and item_count for quick validation. This helps the Orders module UI show "Menu last updated: X mins ago" if needed.

---

## API Endpoints for This Sprint

**GET /api/menu/variants/:id/recipe** — requires ACCESS_MENU permission. Returns the complete recipe for a variant including all ingredient rows from recipe_ingredients joined with ingredient names and units. Also returns a list of all available ingredients from the Stock module (for the search panel). Returns both regular stock ingredients and internal menu items as two separate arrays in the response so the frontend can display them distinctly.

**PUT /api/menu/variants/:id/recipe** — requires ACCESS_MENU permission. Accepts a complete array of recipe entries each with ingredient_id and quantity. In a single database transaction, delete all existing recipe_ingredients rows for this variant and insert the new rows. After successful insert, update the has_recipe column on the variant to 1 if the recipe array is non-empty or to 0 if the recipe array is empty (this allows clearing a recipe). Create an audit log entry with the action VARIANT_RECIPE_UPDATED, the variant id, and a JSON summary of the new recipe. Emit a MENU_CHANGED event. Return the updated recipe.

**GET /api/menu/modifiers/:id/ingredients** — requires ACCESS_MENU permission. Returns the modifier's current ingredient mapping from modifier_ingredients joined with ingredient names and units.

**PUT /api/menu/modifiers/:id/ingredients** — requires ACCESS_MENU permission. Same complete-replacement transaction pattern as the variant recipe endpoint. Create an audit log entry with action MODIFIER_INGREDIENTS_UPDATED. Emit a MENU_CHANGED event. Return the updated ingredient mapping.

**GET /api/menu/pos-data** — requires ACCESS_ORDERS permission. Returns the cached POS data as described above. If the cache is empty (first request or after invalidation), build it from the database before returning. The response must always be the current active menu state. Include cache metadata in the response.

---

## Updating has_recipe Display in Sprint 7 Components

Now that recipe saving is implemented, the "No recipe — stock tracking disabled" warning on variant rows in the expanded item card must be fully wired. After a successful recipe save via PUT /api/menu/variants/:id/recipe, update the variant's has_recipe value in the frontend state for the Menu module. The warning indicator should disappear immediately for that variant without requiring a full page reload.

Similarly, after saving modifier ingredients, update the "Edit Ingredients" button text beside each modifier to show the count of mapped ingredients.

---

## Empty State for Ingredients in Recipe Modal

Add a check when the Recipe Configuration modal opens: if the Stock module has zero ingredients configured, show the full empty state in the left section: "No ingredients available. Please add ingredients in the Stock module before configuring recipes." with an info icon in the blue color. The save button should still be functional in case the user wants to clear an existing recipe.

---

## Socket.io Events

After a successful PUT /api/menu/variants/:id/recipe, emit a MENU_CHANGED event with entity_type as variant, entity_id as the variant id, and change_type as RECIPE_UPDATED.

After a successful PUT /api/menu/modifiers/:id/ingredients, emit a MENU_CHANGED event with entity_type as modifier, entity_id as the modifier id, and change_type as INGREDIENTS_UPDATED.

Both of these events must also call invalidatePosDataCache to ensure the POS data cache is refreshed.

---

## What the App Should Look Like After This Sprint

When the Admin clicks "Configure Recipe" on any variant row in the expanded item card, the full Recipe Configuration modal opens. The left panel shows a search input and the ingredient list fetched from the Stock module. If no ingredients exist in Stock, the empty state message is shown.

Adding an ingredient by clicking it moves it to the right recipe list with a default quantity of 1. The Admin can change the quantity inline. Clicking remove returns it to the available list. Clicking Save Recipe saves the complete recipe and the "No recipe — stock tracking disabled" warning disappears from the variant row.

Clicking Cancel with unsaved changes shows the discard confirmation modal. Clicking Cancel with no changes closes silently.

The same flow works for the Modifier Ingredient Mapping modal opened from any modifier row.

When any device or browser calls GET /api/menu/pos-data, it receives the complete structured active menu in under 200ms. Changing any menu item in the Admin interface immediately invalidates the cache. The next call to /api/menu/pos-data rebuilds the cache from the database.

The "Configure Recipe" button text updates after a recipe is saved to indicate the recipe is configured. The modifier "Edit Ingredients" button shows the mapped ingredient count after saving.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The Recipe Configuration modal and the Modifier Ingredient Mapping modal use staged (non-auto-save) editing. All changes are held in the modal's local React state and only written to the database when Save Recipe or Save is explicitly clicked. This is different from the auto-save behavior of the inline fields in Sprint 7.

The recipe save endpoint must always perform a complete replacement in a single transaction — delete all existing rows and insert new ones. Never do incremental adds and removes. This prevents partial state issues if the save is interrupted.

The POS data cache must be invalidated on every single menu mutation without exception. If the cache is stale, waiters will see outdated menus during order creation. Use both the direct invalidatePosDataCache call and the MENU_CHANGED event to ensure this.

The /api/menu/pos-data endpoint must only include items that have at least one active variant. Items with no active variants are completely excluded from POS data even if the item itself is active.

Do not modify any Sprint 1 through 7 functionality except to wire the "Configure Recipe" and "Edit Ingredients" placeholder modals to the real implementations built in this sprint, and to add the invalidatePosDataCache call to all existing menu mutation endpoints from Sprint 7.
