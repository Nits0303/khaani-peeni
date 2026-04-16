# Sprint 4 — Restaurant Settings: System Config, Business Config & Table Management
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 4. Sprints 1, 2, and 3 are complete — the Electron shell, full database schema, auth system, first-time setup wizard, and login screens are all working.

In this sprint your job is to build three of the six sub-sections inside the Restaurant Settings page: System Configuration, Business Configuration, and Table Management. You will also build the foundational layout of the Restaurant Settings page itself — the left sub-navigation panel and the right content area — because all six sub-sections (including the ones built in Sprint 5) will live inside this layout.

After this sprint, an authenticated Admin can open Restaurant Settings, navigate between sub-sections using the left panel, configure the outlet's currency and timezone, set the outlet type and daily sales target, and manage the restaurant's physical tables.

Read this entire prompt carefully before writing anything. Settings changes have cascading effects on other modules, and the rules around what gets affected and what does not must be implemented precisely.

---

## Restaurant Settings Page Layout

The Restaurant Settings page uses a two-panel layout that fills the full content area (the space to the right of the sidebar and below the top bar).

The left panel is a fixed-width vertical navigation list showing the six sub-sections. Use the card background color for this panel. Each sub-section is a clickable item. The active sub-section is highlighted with the accent color as a left border and a slightly lighter background fill. Inactive items use the muted text color. On hover, items brighten slightly. The six sub-section items in order are:

- System Configuration
- Business Configuration
- Table Management
- Staff and Role Management
- Billing Preferences
- Audit and Activity Logs

Staff and Role Management, Billing Preferences, and Audit and Activity Logs are built in Sprint 5. For this sprint, clicking those three items should show a placeholder panel on the right that says "Coming Soon" in the muted text color. Do not hide or disable them — they must be visible and clickable but show placeholder content.

The right panel occupies the remaining space and renders the content of the selected sub-section. It should have consistent padding and use the page background color. The top of the right panel should always show the sub-section name as a heading in the yellow color and a brief description in the muted text color beneath it.

The default sub-section shown when the Settings page first loads is System Configuration.

The entire Settings page including both panels is only accessible to users with the CAN_CONFIGURE_SETTINGS permission. Use the ProtectedRoute component from Sprint 3 to enforce this. Users without this permission who navigate to /settings should see the Access Denied screen.

---

## Reusable Components to Build in This Sprint

Before building the sub-section content, create the following reusable components. These will be used throughout this sprint and all future sprints.

### Confirmation Modal

Build a reusable ConfirmationModal component. This component is used for all destructive or high-risk actions throughout the entire application. It must follow this exact pattern without exception:

The modal overlays the entire screen with a semi-transparent backdrop using the modal background color at reduced opacity. The modal card itself uses the modal background color and is centered on screen.

The modal accepts these props: a title string, a description string explaining what will happen if the user confirms, an optional warning string for extra-cautious messaging shown in the yellow color, and two callback functions — one for Cancel and one for Confirm.

The modal always shows exactly two buttons side by side: a Cancel button on the left using a neutral style and a Confirm button on the right using the accent color. No third option, no close icon in the corner that dismisses without choosing. The only way to close this modal is by clicking Cancel or Confirm.

The Confirm button should accept an optional destructive prop. When destructive is true, the Confirm button uses the red color instead of the accent color. Use this for actions like deleting a table or deactivating staff.

### Change Awareness Modal

Build a reusable ChangeAwarenessModal component used specifically when a system configuration change will only affect future records and not existing historical data. It extends ConfirmationModal with a standard message: "This change will apply only to future transactions and records. All existing data will remain unchanged." shown in the yellow color as a warning. It accepts a title describing what is being changed and the two callback functions.

### Form Field Components

Build a consistent set of form input components that all use the dark theme. Every form field in the application should use these components for visual consistency. Build the following:

A TextInput component with a label above it, an input field using the card background color with white text, a muted placeholder, a red error message below it when in error state, and an optional helper text below in muted color.

A SelectInput component styled the same way as TextInput but renders a dropdown. Must look native to the dark theme — not the default browser select appearance.

A ToggleSwitch component for boolean on/off settings. Uses the green color when on and the muted color when off. Shows a label beside it.

A NumberInput component identical to TextInput but accepts only numeric values with optional min and max constraints.

These components will be imported and used throughout Settings and all future module pages.

---

## Sub-Section: System Configuration

### Purpose

System Configuration controls the global environment-level parameters that affect how timestamps and currency are displayed across the entire application.

### Content

Display a settings form with the following two fields:

**Currency** — a SelectInput showing the currently configured currency from outlet_config. The options are the same currencies shown in the setup wizard: Indian Rupee (₹ — INR), US Dollar ($ — USD), Euro (€ — EUR), British Pound (£ — GBP), UAE Dirham (AED), Singapore Dollar (SGD). Show the current saved value as the selected option.

**Timezone** — a searchable SelectInput showing the currently configured timezone from outlet_config. Same timezone list as the setup wizard. Show the current saved value as the selected option.

Below the two fields, place a Save Changes button using the accent color.

### Save Behavior

When the Save Changes button is clicked, do not save immediately. Instead, open the ChangeAwarenessModal first. The modal title should be "Update System Configuration". After the admin confirms in the modal, send a PUT request to /api/settings/outlet with the updated currency and timezone values. On success, show a toast notification in the green color: "System configuration updated successfully." On failure, show a toast in the red color: "Failed to save changes. Please try again."

### Settings Load Rule

When the Settings page loads (and specifically when System Configuration is the active sub-section), fetch the current outlet_config data from GET /api/settings/outlet and populate the form fields with the current values. Show a loading skeleton while the data is being fetched. Do not show empty fields.

The fetched currency and timezone values should also be stored in a lightweight settings cache in Zustand so other parts of the app can read the current currency symbol without re-fetching. Update this cache whenever settings are saved successfully.

### API Endpoints for This Sub-Section

**GET /api/settings/outlet** — requires ACCESS_SETTINGS permission. Fetches the single row from outlet_config and returns all its fields. Never return the id column directly — the response should be a clean settings object.

**PUT /api/settings/outlet** — requires CAN_CONFIGURE_SETTINGS permission. Accepts any subset of outlet_config fields and updates them. Use a partial update pattern — only the fields present in the request body are updated. After updating, create an audit_log entry recording what changed, who changed it, and when. Return the updated outlet config.

---

## Sub-Section: Business Configuration

### Purpose

Business Configuration controls settings that directly influence operational behavior and the Dashboard display.

### Content

Display a settings form with the following two fields:

**Daily Sales Target** — a NumberInput field. The value is the daily revenue target in the restaurant's configured currency. Store and retrieve it in paise (multiplied by 100) from the outlet_config column daily_sales_target but display it to the admin in full rupee/currency units (divide by 100 for display, multiply by 100 before saving). Show the currency symbol before the input field. The field is optional — it can be left blank or set to zero, which means no target is configured. When no target is set, the Dashboard sales indicator will show in neutral color (explained in the Dashboard sprint). Show helper text: "Used to display the green/red sales indicator on the Dashboard. Leave blank to disable."

**Outlet Type** — a SelectInput with three options: Dine-in, QSR (Quick Service Restaurant), and Cloud Kitchen. Show the current saved value. Include brief descriptions for each option beneath the selector as helper text, same as the setup wizard.

Below the fields, place a Save Changes button.

### Save Behavior — Outlet Type Change

Changing the Outlet Type is a significant action that immediately changes how the Orders module works. When the admin clicks Save Changes and the Outlet Type has been changed from the current value, open the ConfirmationModal before saving. The modal title should be "Change Outlet Type". The description should be: "This will immediately change how orders are created and displayed in the Orders module. Active orders currently in progress will not be affected. New orders created after this change will follow the updated outlet type rules." Use the destructive prop on the Confirm button.

If only the Daily Sales Target changed and not the Outlet Type, no confirmation modal is needed — save directly after clicking Save Changes and show a success toast.

If both changed, show the Outlet Type confirmation modal (it covers the more significant change).

### Save Behavior — Daily Sales Target Only

When only the Daily Sales Target changes, call PUT /api/settings/outlet directly without a confirmation modal. Show success or failure toasts.

### API Integration

Use the same GET /api/settings/outlet and PUT /api/settings/outlet endpoints defined for System Configuration. The PUT endpoint handles partial updates so only the changed fields need to be sent.

After saving, update the Zustand settings cache with the new outlet type and daily sales target so the Dashboard and Orders module can read these values reactively.

---

## Sub-Section: Table Management

### Purpose

Table Management is where the Admin creates and manages the physical tables in the restaurant. These tables appear in the Orders module. This sub-section is only functionally relevant for Dine-in outlet types but must always be accessible in Settings regardless of outlet type.

### Content

The Table Management sub-section has two parts: a table list and an Add Table form.

**Table List** — displays all restaurant tables including both active and soft-disabled ones. Use a clean list or card grid layout. Each table entry shows:
- The table name (e.g. Table 1, Table A)
- The seat count with a seat icon
- The status: Active shown with a green badge or Disabled shown with a muted grey badge
- Two action buttons: an Edit button (pencil icon) and a Delete button (trash icon)

Soft-disabled tables (is_active = 0) appear in the list with reduced opacity and the Disabled badge. They are visible to Admin at all times.

If no tables have been created yet, show an empty state: a centered icon with the message "No tables created yet. Add your first table below." in the muted text color.

**Add Table Form** — shown below the table list or in a side panel (choose whichever fits the layout better). The form has two fields:
- Table Name — a TextInput, required. Placeholder: "e.g. Table 1, Table A, Window Seat"
- Seats — a NumberInput with min 1 and max 50, required, default value of 4.

A green Add Table button. When clicked, validate the fields inline, then call POST /api/tables. On success, the new table appears in the list immediately without a full page reload. Show a success toast: "Table added successfully." Clear the form fields after successful addition.

### Edit Table

When the Edit button is clicked on a table, open a modal (using the modal background color). The modal title is "Edit Table". Show the same two fields (Table Name and Seats) pre-populated with the current values. A Save Changes button and a Cancel button. On save, call PUT /api/tables/:id. On success, update the table in the list immediately and show a success toast: "Table updated successfully."

### Delete Table

When the Delete button is clicked on a table, the system must first determine whether the table can be hard deleted or only soft disabled. Make a request to check for historical orders referencing this table. Based on the response:

**Case A — No orders at all referencing this table:** The table can be hard deleted. Show the ConfirmationModal with title "Delete Table", description "This table has no order history. It will be permanently deleted and cannot be recovered.", and the destructive Confirm button. On confirm, call DELETE /api/tables/:id. On success, remove the table from the list immediately. Show a success toast: "Table deleted."

**Case B — Has historical orders but no active orders currently:** The table cannot be hard deleted. Show the ConfirmationModal with title "Disable Table", description "This table has historical order records and cannot be permanently deleted. It will be disabled and hidden from the Orders module. All historical records referencing this table will be preserved.", and the destructive Confirm button. On confirm, the table's is_active is set to 0 via DELETE /api/tables/:id (the API handles the decision of hard vs soft delete). Show a success toast: "Table disabled."

**Case C — Has active orders right now:** Deletion is blocked entirely. Show a non-destructive ConfirmationModal (just an informational dialog with only a Close/OK button) with the message "This table cannot be deleted because it has active orders in progress. Please complete or cancel all active orders on this table before deleting it." Do not perform any delete action.

The frontend should not try to determine which case applies on its own — it sends the DELETE request and the API returns the appropriate response indicating what happened.

### Table Rename Impact

When a table is renamed via the Edit flow, show an informational note below the Table Name field in the modal in the muted color: "Renaming this table will not affect historical receipts and orders. They will continue to show the table name as it was at the time of the transaction." This is a static informational note, not a confirmation gate.

### API Endpoints for Table Management

**GET /api/tables** — requires ACCESS_ORDERS permission (so waiters can see tables in the Orders module, which is built in a later sprint). Returns all tables including soft-disabled ones when called from Settings context. Include an is_occupied boolean in the response derived from checking whether any active order exists for each table_id.

**POST /api/tables** — requires CAN_CONFIGURE_SETTINGS permission. Accepts table name and seats. Validates that table name is not empty. Inserts into restaurant_tables. Creates an audit_log entry. Returns the created table.

**PUT /api/tables/:id** — requires CAN_CONFIGURE_SETTINGS permission. Accepts table name and/or seats. Partial update. Creates an audit_log entry recording the old and new values. Returns the updated table.

**DELETE /api/tables/:id** — requires CAN_CONFIGURE_SETTINGS permission. This endpoint must implement the three-case deletion logic:

First check whether any order exists referencing this table_id. If no orders exist at all, hard delete the row from restaurant_tables and return a response indicating permanent deletion occurred.

If orders exist, check whether any of those orders have a status of PENDING, IN_PROCESS, or COMPLETED (active statuses). If active orders exist, return a 409 Conflict error with a clear message that the table cannot be deleted due to active orders.

If orders exist but none are active (all are BILLED or CANCELLED), soft delete by setting is_active to 0 and return a response indicating the table was disabled rather than deleted.

In all success cases, create an audit_log entry.

---

## Audit Logging for This Sprint

Every change made through the Settings API endpoints in this sprint must create an entry in the audit_logs table. This is a hard requirement — settings changes without audit trails are not acceptable.

For each audit log entry, store: the user_id of the admin making the change (from the JWT payload on the request), the action string describing what happened (use descriptive strings like OUTLET_CONFIG_UPDATED, TABLE_CREATED, TABLE_UPDATED, TABLE_DELETED, TABLE_DISABLED), the entity_type (use outlet_config for settings changes and table for table changes), the entity_id (the table id for table actions, null for outlet config since it is a single row), the old_value as a JSON string of the previous state before the change, the new_value as a JSON string of the new state after the change, and the created_at timestamp.

---

## Toast Notification System

Build a global toast notification system that will be used throughout the entire application from this sprint forward. Toast notifications appear in the top-right corner of the screen (above the top bar level, floating over all content). Multiple toasts can stack vertically.

Each toast has a type: success (green left border and icon), error (red left border and icon), warning (yellow left border and icon), and info (blue left border and icon). Each toast shows a short message, the type icon on the left, and a close button on the right. Toasts auto-dismiss after 4 seconds for success and info types and after 6 seconds for error and warning types. The close button dismisses immediately.

Create a useToast hook that any component can call to show a toast. The hook exposes showSuccess, showError, showWarning, and showInfo functions that each accept a message string.

Store active toasts in the Zustand UI store created in Sprint 1. The toast container component should be rendered at the root App level so it floats above all page content.

---

## Settings Data Caching

Create a settings slice in the Zustand store (or a dedicated settings store) that caches the most frequently needed outlet_config values: shop_name, currency_symbol, currency_code, timezone, outlet_type, tax_mode, tax_calc_mode, gst_rate, and daily_sales_target.

This cache is populated when the user first loads the Settings page and is updated whenever settings are saved. Other modules (Dashboard, Orders, Receipts, Analytics) will read from this cache rather than making their own API calls to fetch outlet config.

On app startup after login, call GET /api/settings/outlet and populate this cache so that the currency symbol and outlet type are available immediately to all modules without waiting for the Settings page to be visited.

---

## What the App Should Look Like After This Sprint

When an authenticated Admin navigates to Restaurant Settings via the sidebar, they see the two-panel layout with the six sub-section items in the left panel. System Configuration is the default active sub-section.

In System Configuration, the current currency and timezone are shown pre-filled from the database. Changing either and clicking Save shows the ChangeAwarenessModal and on confirmation saves the changes with a success toast.

In Business Configuration, the current daily sales target and outlet type are shown pre-filled. Changing the outlet type triggers the confirmation modal. Saving works correctly with appropriate toasts.

In Table Management, the admin can add new tables, edit existing ones, and delete them with the correct behavior based on whether the table has historical orders. All changes are reflected immediately in the list.

Clicking Staff and Role Management, Billing Preferences, or Audit and Activity Logs shows a "Coming Soon" placeholder.

Non-admin users who navigate to /settings see the Access Denied screen from Sprint 3.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

Every API route added in this sprint must use the auth middleware from Sprint 3 and check the appropriate permission flag before executing.

The ConfirmationModal and ChangeAwarenessModal components must have exactly two buttons — Cancel and Confirm — with no other dismiss mechanism. This rule applies to every use of these components throughout the application forever.

The three-case table deletion logic must be implemented entirely on the server side. The frontend simply calls DELETE /api/tables/:id and renders the appropriate modal based on the API response. The frontend must not independently query orders to decide which case applies.

The toast system built in this sprint must be used for all success and error feedback throughout this sprint and all future sprints. No alert() calls, no inline success/error text that disappears — only the toast system.

Do not modify any Sprint 1, 2, or 3 files except to add the settings cache population call after login in the auth flow (call GET /api/settings/outlet and populate the Zustand settings store immediately after a successful login).

All form inputs must use the reusable form field components built at the start of this sprint. Do not use raw HTML input elements with inline styles in page components.
