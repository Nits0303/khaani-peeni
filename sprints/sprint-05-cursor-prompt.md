# Sprint 5 — Restaurant Settings: Staff, Roles & Billing Preferences
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 5. Sprints 1 through 4 are complete — the Electron shell, full database schema, auth system, login screens, and the Restaurant Settings page with System Configuration, Business Configuration, and Table Management sub-sections are all working.

In this sprint your job is to build three remaining sub-sections inside the Restaurant Settings page: Staff and Role Management, Billing Preferences, and Audit and Activity Logs. After this sprint, the Restaurant Settings page will be fully complete. An authenticated Admin will be able to manage all staff accounts, create and configure custom roles with granular permissions, configure all billing-related preferences including GST and tax settings, and view a complete searchable audit trail of all system changes.

Read this entire prompt carefully before writing anything. Staff and role management has several critical safety rules that must be implemented exactly as specified. Billing preferences directly affect how invoices are calculated and must be treated as high-risk configuration.

---

## Sub-Section: Staff and Role Management

This sub-section is split into two tabs within the right content panel: a Staff tab and a Roles tab. Show both tabs at the top of the right panel. The Staff tab is active by default when the sub-section loads.

---

### Staff Tab

#### Staff List

Display all staff members — both active and deactivated — in a table or card list. Each row or card shows:

- The staff member's full name
- Their username in muted text below the name
- Their assigned role as a colored badge. Use the accent color for Admin, the blue color for Cashier, the green color for Waiter, and the yellow color for Kitchen Staff. For custom roles created by the Admin, use the muted color.
- Their account status as a badge: Active shown in green, Deactivated shown in red with the label "(Deactivated)" appended to the name in muted text
- An Edit button (pencil icon)
- A Deactivate button (person with X icon) for active accounts, or a Reactivate button (person with checkmark icon) for deactivated accounts

Deactivated staff members are shown in the list with reduced opacity. They must never be hidden from the Admin view.

If no staff members have been created beyond the Admin account, show only the Admin's row. The Admin account itself shows with the Admin role badge.

#### Add Staff Button

Place an Add Staff button using the accent color in the top right of the Staff tab content area. Clicking it opens an Add Staff modal.

#### Add Staff Modal

The modal uses the modal background color and has the title "Add Staff Member". It contains the following fields:

Full Name — TextInput, required.

Username — TextInput, required. Minimum 4 characters. Alphanumeric and underscores only. Must be unique across all staff — validate uniqueness by calling a check endpoint before allowing submission. Show a real-time uniqueness check: after the user stops typing (debounced 600ms), show a loading indicator, then either a green checkmark with "Username available" or a red error "Username already taken." Usernames are permanently unique even after deactivation — a deactivated account's username cannot be reused.

Password — password TextInput with show/hide toggle, required. Same strength requirements as the setup wizard: minimum 8 characters, at least one uppercase, one lowercase, one number. Show the password strength indicator.

Confirm Password — password TextInput with show/hide toggle, required. Must match Password exactly.

Assigned Role — SelectInput showing all active roles. Required. No default selection — admin must explicitly choose. Do not pre-select any role.

PIN — NumberInput, optional. If entered, must be exactly 4 to 6 digits. Only numeric characters allowed. Show helper text: "Optional. Staff can use this PIN for quick login during service."

A Create Staff button using the accent color. Disabled until all required fields are valid. On submit, call POST /api/staff. On success, close the modal, add the new staff member to the list immediately, and show a success toast: "Staff member created successfully."

#### Edit Staff Modal

Clicking Edit on any staff member opens the Edit Staff modal pre-populated with their current data. The modal title is "Edit Staff Member". Contains the same fields as Add Staff except:

- The Password and Confirm Password fields are not shown — password changes for staff are handled by the Admin through a separate Reset Password action
- Add a Reset Password section below the form fields with a separate Reset Password button. Clicking it opens a nested sub-modal with just two fields: New Password and Confirm New Password, with the same validation rules. On submit, hash and update the password, invalidate all active sessions for that user, and show a success toast: "Password reset successfully. The staff member will need to log in again."
- The username field is editable but still enforces uniqueness validation the same way as Add Staff
- The Assigned Role field shows the current role and can be changed

A Save Changes button. On submit, call PUT /api/staff/:id. On success, update the staff member in the list immediately and show a success toast: "Staff member updated successfully."

#### Deactivate Staff

When the Deactivate button is clicked, show the ConfirmationModal with:
- Title: "Deactivate Staff Member"
- Description: "This staff member will no longer be able to log in. All their historical orders, receipts, and activity will be preserved. You can reactivate this account at any time."
- Use the destructive prop on the Confirm button

Before calling the deactivation API, enforce these safety rules on the frontend:

A staff member cannot deactivate their own account. If the logged-in user tries to deactivate themselves, show an error toast: "You cannot deactivate your own account." and do not open the confirmation modal.

The system must always have at least one active Admin. If the admin being deactivated is the last active Admin, show an error toast: "Cannot deactivate the last active Admin account. The system requires at least one active Admin." and do not open the confirmation modal. Check this by counting active users with the Admin role on the client side using the data already loaded in the staff list.

On confirm, call PUT /api/staff/:id/deactivate. On success, update the staff member's status badge to Deactivated in the list immediately. Show a success toast: "Staff member deactivated."

#### Reactivate Staff

When the Reactivate button is clicked, show the ConfirmationModal with:
- Title: "Reactivate Staff Member"
- Description: "This staff member will be able to log in again with their existing credentials."
- Use the standard (non-destructive) Confirm button

On confirm, call PUT /api/staff/:id with is_active set to 1. On success, update the status badge to Active. Show a success toast: "Staff member reactivated."

---

### Roles Tab

#### Roles List

Display all roles — both default and custom — in a list. Each role entry shows:

- The role name
- A "Default" badge in the blue color for the four built-in roles (is_default = 1). Custom roles show no badge.
- A summary of how many permissions are granted to this role, shown in muted text: e.g. "14 permissions granted"
- The number of active staff members assigned to this role in muted text: e.g. "3 staff members"
- An Edit button
- A Delete button — disabled and greyed out for default roles with a tooltip: "Default roles cannot be deleted"

#### Add Role Button

Place an Add Role button in the top right of the Roles tab. Clicking it opens the Add Role modal.

#### Add Role Modal and Edit Role Modal

Both modals are identical in structure. The Add modal has the title "Create New Role" and the Edit modal has the title "Edit Role: [role name]". They contain:

**Role Name** — TextInput, required. Must be unique. For the Edit modal, pre-populate with the current role name.

**Permissions** — a full permission matrix UI. This is the most important part of the Roles tab. Display all 20 permission flags organized into groups with group headings. The groups and flags are:

Module Access group:
- ACCESS_DASHBOARD — "Access the Dashboard module"
- ACCESS_ORDERS — "Access the Orders module"
- ACCESS_MENU — "Access the Menu module"
- ACCESS_STOCK — "Access the Stock module"
- ACCESS_RECEIPTS — "Access the Receipts module"
- ACCESS_ANALYTICS — "Access the Analytics module"
- ACCESS_SETTINGS — "Access Restaurant Settings"

Operational Permissions group:
- CAN_CREATE_ORDER — "Create new orders"
- CAN_EDIT_ORDER — "Modify existing orders (add/remove items, change quantity)"
- CAN_CANCEL_ORDER — "Cancel items or entire orders"
- CAN_MARK_ORDER_COMPLETED — "Mark an order as Completed"
- CAN_SEND_KOT — "Send KOT to kitchen"

Financial Control group:
- CAN_REOPEN_BILLED_ORDER — "Reopen a completed and billed receipt for editing"
- CAN_VOID_RECEIPT — "Mark a receipt as VOID (irreversible)"
- CAN_PRINT_INVOICE — "Print or reprint invoices"

Stock Control group:
- CAN_LOG_WASTAGE — "Log ingredient wastage"
- CAN_ADD_STOCK — "Add inward stock entries"

Admin Control group:
- CAN_MANAGE_STAFF — "Add, edit, and deactivate staff members"
- CAN_MANAGE_ROLES — "Create, edit, and delete roles and assign permissions"
- CAN_CONFIGURE_SETTINGS — "Access and modify all system configuration"

Each permission is displayed as a row with the permission name on the left, its description in muted text below the name, and a ToggleSwitch on the right. All toggles are off by default for new roles. For the Edit modal, the toggles reflect the current granted state for that role.

Add a "Select All" and "Deselect All" button at the top of the permission matrix for convenience.

A Save button. On submit, call POST /api/roles for new roles or PUT /api/roles/:id for edits.

**Critical rule for role permission updates:** When a role's permissions are changed via PUT /api/roles/:id, the changes must take effect immediately for all users currently logged in with that role. This is achieved by broadcasting a ROLE_PERMISSIONS_UPDATED Socket.io event to all connected clients. On the frontend, when this event is received, update the Zustand auth store's permissions array for the current user if their role matches the updated role, without requiring a logout. The updated permissions take effect on the user's very next action.

Show a ConfirmationModal before submitting role permission changes with the title "Update Role Permissions" and the description: "Permission changes will take effect immediately for all staff members currently assigned to this role. No re-login is required." Use the standard Confirm button.

#### Delete Role

When the Delete button is clicked on a custom role, first check whether any staff members are currently assigned to this role. This check is visible in the roles list (the "X staff members" count). If the count is greater than zero, show a non-destructive informational modal: "This role cannot be deleted because [X] staff member(s) are currently assigned to it. Please reassign all staff members to a different role before deleting." with only a Close button. Do not proceed with deletion.

If the count is zero, show the ConfirmationModal with title "Delete Role", description "This role has no staff members assigned to it and will be permanently deleted.", and the destructive Confirm button. On confirm, call DELETE /api/roles/:id. On success, remove the role from the list and show a success toast: "Role deleted."

---

### API Endpoints for Staff and Role Management

**GET /api/staff** — requires CAN_MANAGE_STAFF permission. Returns all staff members (active and deactivated) with their role name included. Also return the total count of active admins (to support the minimum Admin safety check on the frontend).

**POST /api/staff** — requires CAN_MANAGE_STAFF permission. Accepts name, username, password, role_id, and optional pin. Validates username uniqueness. Hashes password with bcrypt cost factor 12. Inserts into users table. Creates audit log entry. Returns the created staff member (without password_hash).

**PUT /api/staff/:id** — requires CAN_MANAGE_STAFF permission. Accepts name, username, role_id, pin, and optionally new_password. If new_password is present, hash it and update password_hash and delete all sessions for that user. Validates username uniqueness excluding the current user. Creates audit log entry. Returns the updated staff member.

**PUT /api/staff/:id/deactivate** — requires CAN_MANAGE_STAFF permission. Enforces the minimum Admin safety rule on the server side: if this user is the last active Admin, return a 400 error. Sets is_active to 0. Deletes all active sessions for the deactivated user so they are immediately logged out. Creates audit log entry. Returns the updated staff member.

**GET /api/staff/check-username** — public within authenticated context, no special permission needed beyond being logged in. Accepts a username query parameter and an optional exclude_id parameter (to allow editing without triggering uniqueness error on the current user's own username). Returns whether the username is available.

**GET /api/roles** — requires CAN_MANAGE_ROLES permission. Returns all roles with their full permission sets and the count of active staff assigned to each role.

**POST /api/roles** — requires CAN_MANAGE_ROLES permission. Accepts role name and an array of permission flag strings. Creates the role and inserts all permission rows in a single transaction. Creates audit log entry. Returns the created role with its permissions.

**PUT /api/roles/:id** — requires CAN_MANAGE_ROLES permission. Accepts role name and a complete array of permission flag strings (not a diff — the full desired permission set). In a single transaction, update the role name and delete all existing role_permissions rows for this role, then insert fresh rows for the new permission set. This ensures the permission set is always exactly what was submitted with no stale permissions lingering. Broadcast ROLE_PERMISSIONS_UPDATED Socket.io event with the role_id and new permissions array. Creates audit log entry. Returns the updated role.

**DELETE /api/roles/:id** — requires CAN_MANAGE_ROLES permission. Refuses deletion if is_default is 1. Refuses deletion if any active staff are assigned. On success, hard deletes the role and all its role_permissions rows. Creates audit log entry.

---

## Sub-Section: Billing Preferences

### Purpose

Billing Preferences is the single source of truth for all financial output configuration. Every change here affects how future invoices are calculated and formatted. Changes never affect existing receipts — those are permanently immutable.

### Content

Display a settings form organized into clearly labeled sections within the right panel.

#### GST and Tax Section

**GST Number (GSTIN)** — TextInput, optional. If entered, validate the format in real time: exactly 15 characters matching the pattern: 2 digits, then 5 uppercase letters, then 4 digits, then 1 uppercase letter, then 1 digit, then Z, then 1 alphanumeric character. Show a green checkmark when valid and a red error when invalid: "Invalid GST format. Please enter a valid GSTIN (e.g. 29ABCDE1234F1Z5)." Show helper text: "Your registered GST identification number. Printed on all invoices."

**FSSAI License Number** — TextInput, optional. If entered, validate that it is exactly 14 numeric digits. Show a green checkmark when valid. Show helper text: "Your FSSAI food safety license number. Printed on all invoices when entered."

**GST Rate** — NumberInput with min 0 and max 18, step 0.5, default shows the current saved rate. Show the % symbol after the input. Store as integer multiplied by 100 (so 5% is 500, 12% is 1200, 18% is 1800). Display in decimal format (divide stored value by 100 for display). Show helper text: "Applies to all items marked as taxable. Maximum allowed rate is 18%."

**Tax Display Mode** — a pair of styled radio buttons or a segmented toggle. Two options:
- Exclusive — "Tax is shown as a separate line on the invoice. Prices displayed to customers do not include tax."
- Inclusive — "Tax is included in the displayed price. No separate tax line shown on the invoice."
Show the current saved value as selected.

**Tax Calculation Mode** — a pair of styled radio buttons or a segmented toggle. Two options:
- Tax on Discounted Total (default) — "Discount is applied first. Tax is then calculated on the reduced amount."
- Tax on Subtotal — "Tax is calculated on the full amount before any discount is applied."
Below this selector, show a live calculation example that updates as the user changes the mode. Use sample numbers: an order subtotal of ₹500, a discount of ₹50, and the currently selected GST rate. Show the step-by-step calculation result for both modes so the admin understands the difference visually.

#### Payment Modes Section

Show a list of all configured payment modes. Each row shows the payment mode name, a drag handle icon on the left for reorder, an active/inactive ToggleSwitch, an Edit button, and a Delete button.

An Add Payment Mode button below the list. Clicking it opens a small inline form or modal with a single TextInput for the mode name. On save, call POST /api/settings/payment-modes. On success, add the new mode to the list immediately.

Clicking Edit opens a modal with the mode name pre-filled. On save, call PUT /api/settings/payment-modes/:id.

Clicking Delete shows the ConfirmationModal with the destructive button. Call DELETE /api/settings/payment-modes/:id on confirm. Show an error toast if the payment mode is referenced in existing receipts: "This payment mode cannot be deleted because it has been used in existing receipts. You can disable it instead."

The drag handle allows reordering. On drag drop, call a bulk reorder endpoint or update sort_order values. The order here determines display order in the billing screen.

#### Additional Charges Section

Show a list of all configured additional charges (such as Service Charge or Packaging Fee). Each row shows the charge name, its type and value (e.g. "10% of subtotal" or "Flat ₹20"), which order types it applies to, an active/inactive ToggleSwitch, an Edit button, and a Delete button.

An Add Charge button below the list. Clicking it opens a modal with the following fields:
- Charge Name — TextInput, required
- Charge Type — SelectInput with options Percentage and Flat Amount
- Value — NumberInput, required. If Percentage is selected, show % suffix and validate max 100. If Flat Amount is selected, show the currency symbol prefix.
- Applies To — SelectInput with options All Orders, Dine-in Only, Takeaway Only, Delivery Only
- Active toggle — default on

On save, call POST /api/settings/additional-charges. On success, add to the list.

Clicking Edit opens the same modal pre-filled. Call PUT /api/settings/additional-charges/:id on save.

Clicking Delete shows the ConfirmationModal. Call DELETE /api/settings/additional-charges/:id on confirm.

#### Invoice Settings Section

**Invoice Number Format** — show a read-only display of the format: "INV-YYYY-MM-DD-XXXXX" with a note: "Invoice numbers are auto-generated and reset daily. This format is fixed and cannot be changed." Use the muted text color for this display.

#### Save Behavior for Billing Preferences

Unlike System Config and Business Config which have a single Save button, Billing Preferences uses section-level saving. Each section (GST and Tax, Payment Modes, Additional Charges) has its own Save button. This prevents accidental changes in one section from affecting another.

For the GST and Tax section, clicking Save must open the ChangeAwarenessModal first with the title "Update Billing Configuration". The description must say: "These changes will apply only to future invoices. All existing receipts are immutable and will not be affected." After confirmation, call PUT /api/settings/outlet with the updated GST fields. Create an audit log entry with enhanced detail for billing configuration changes. Show a success toast.

Tax mode and tax calculation mode changes are classified as high-risk. During the save operation, disable the Save button and show a loading spinner to prevent duplicate submissions. Re-enable only after the operation completes or fails.

Payment mode and additional charge saves do not require a ChangeAwarenessModal — they save directly with success/error toasts.

### API Endpoints for Billing Preferences

**GET /api/settings/payment-modes** — requires ACCESS_SETTINGS permission. Returns all payment modes ordered by sort_order.

**POST /api/settings/payment-modes** — requires CAN_CONFIGURE_SETTINGS permission. Accepts name. Creates payment mode with the next available sort_order. Creates audit log entry. Returns the created payment mode.

**PUT /api/settings/payment-modes/:id** — requires CAN_CONFIGURE_SETTINGS permission. Accepts name, is_active, sort_order. Creates audit log entry. Returns the updated payment mode.

**DELETE /api/settings/payment-modes/:id** — requires CAN_CONFIGURE_SETTINGS permission. Check if this payment mode is referenced in any receipts row (payment_mode_id). If yes, return a 409 error. If no references, hard delete. Creates audit log entry.

**GET /api/settings/additional-charges** — requires ACCESS_SETTINGS permission. Returns all additional charges.

**POST /api/settings/additional-charges** — requires CAN_CONFIGURE_SETTINGS permission. Accepts name, charge_type, value (stored times 100), apply_to, is_active. Creates audit log entry. Returns the created charge.

**PUT /api/settings/additional-charges/:id** — requires CAN_CONFIGURE_SETTINGS permission. Partial update. Creates audit log entry. Returns the updated charge.

**DELETE /api/settings/additional-charges/:id** — requires CAN_CONFIGURE_SETTINGS permission. Hard delete. Creates audit log entry.

---

## Sub-Section: Audit and Activity Logs

### Purpose

The Audit and Activity Logs sub-section provides the Admin with a read-only, searchable, paginated view of every meaningful system change logged in the audit_logs table. This is a compliance and accountability tool.

### Content

#### Top Controls

A search input on the left that searches across the action field and entity_type field. Debounced at 300ms.

Three filter dropdowns side by side:
- User filter — a SelectInput showing all staff members (active and deactivated). Default: All Users.
- Action Type filter — a SelectInput with grouped options corresponding to the major action categories: Settings Changes, Staff Changes, Role Changes, Menu Changes, Order Changes, Receipt Changes, Stock Changes, Billing Changes. Default: All Actions.
- Date Range filter — a SelectInput with presets: Today, Last 7 Days, This Month, Last Month, and Custom. Custom opens two date pickers for from and to dates. Maximum range for custom is 365 days. Default: Last 7 Days.

A Clear Filters button that resets all filters to their defaults.

#### Audit Log Table

Display audit log entries in a table with the following columns:

- Timestamp — the created_at value formatted as DD/MM/YYYY HH:MM:SS in the outlet's configured timezone. Show in muted text.
- User — the full name of the user who performed the action. If user_id is null (system action), show "System" in a blue badge.
- Action — the action string formatted in a human-readable way. Convert the raw action string to readable text: OUTLET_CONFIG_UPDATED becomes "Outlet Config Updated", TABLE_CREATED becomes "Table Created", etc. Show in the white primary text color.
- Entity — the entity_type and entity_id shown together, e.g. "table #5" or "staff #3". Show in muted text.
- Changes — a "View Changes" button that opens a detail modal. Show this button only if old_value or new_value is populated.

The table must support pagination. Show 25 rows per page. Include Previous and Next buttons and a page indicator. For large datasets, use the indexed queries from Sprint 2 to keep queries fast.

#### Changes Detail Modal

When "View Changes" is clicked on an audit log entry, open a modal showing the before and after state of the changed entity. Display old_value and new_value as a side-by-side diff view: left side shows the previous state in red-tinted fields, right side shows the new state in green-tinted fields. Only show fields that actually changed — skip fields that are identical between old and new.

#### Empty States

If no audit logs exist: show the centered empty state icon with "No activity recorded yet." in muted text.

If no results match the current filters: show "No logs match the selected filters. Try adjusting your search or filters." with a Clear Filters button.

#### API Endpoints for Audit Logs

**GET /api/audit-logs** — requires CAN_CONFIGURE_SETTINGS permission. Accepts query parameters: search (string), user_id (integer), action_category (string, maps to a set of action strings), date_from (ISO date), date_to (ISO date), page (integer, default 1), limit (integer, default 25). Returns paginated results with total count and total pages. Uses the idx_audit_entity and idx_audit_user indexes for performance.

---

## Settings Cache Update After This Sprint

After Billing Preferences are saved, update the Zustand settings cache with the new tax_mode, tax_calc_mode, and gst_rate values so the billing screen (built in a later sprint) always reads the current configuration.

After role permissions are updated via the ROLE_PERMISSIONS_UPDATED Socket.io event, update the auth store permissions for the current user if their role_id matches. This ensures real-time permission enforcement without requiring re-login.

---

## What the App Should Look Like After This Sprint

The Restaurant Settings page is now fully complete. All six sub-sections are functional.

In Staff and Role Management, the Admin can add new staff members with all validation working, edit existing staff, deactivate and reactivate accounts (with the minimum Admin safety rule enforced), and manage custom roles with the full permission matrix. Role permission changes take effect immediately for logged-in users.

In Billing Preferences, the Admin can configure GSTIN (with live format validation), FSSAI, GST rate, tax display mode, tax calculation mode with the live example, payment modes with drag-to-reorder, and additional charges. All billing preference changes are protected by the ChangeAwarenessModal for the GST section.

In Audit and Activity Logs, the Admin can search and filter all system activity and view before/after diffs for any change.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The minimum Admin safety rule must be enforced on both the frontend (using the loaded staff list data) and the server side (as a hard check before executing deactivation). Both layers must enforce it independently.

Role permission changes must broadcast the ROLE_PERMISSIONS_UPDATED Socket.io event immediately after the database transaction commits. The frontend must handle this event and update the Zustand auth store in real time.

Staff deactivation must immediately invalidate all sessions for the deactivated user by deleting their session rows. This ensures a deactivated staff member who is currently logged in is immediately logged out on their next API request.

The permission matrix in the role modal must show all 20 flags organized into the five groups as described. Do not show them as a flat ungrouped list.

All API endpoints in this sprint must use the auth middleware and check the appropriate permission flag. No endpoint in this sprint is publicly accessible.

The Audit Log table must be paginated server-side, not client-side. Do not fetch all audit log rows and paginate in the browser.

Do not modify any functionality from Sprints 1 through 4. Only add new routes, new components, and extend existing components where explicitly instructed (such as updating the Zustand settings cache after billing preference saves and handling the ROLE_PERMISSIONS_UPDATED event in the auth store).
