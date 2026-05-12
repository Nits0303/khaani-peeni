# Sprint 22 — Branch Management System (BMS)
## Cursor-Ready Prompt

---

You are working on the khaani-peeni Restaurant POS desktop application. All V1 modules and Sprint 21 (Infrastructure module) are complete. This sprint introduces Sprint 22: the Branch Management System — a V2 feature that upgrades khaani-peeni from a single-restaurant system to a multi-branch capable platform.

This is the most architecturally significant sprint in the entire project. Every module in the application is affected. Read every section of this prompt completely and carefully before writing a single line of code. The branch isolation rules are absolute and non-negotiable. No cross-branch data leakage is acceptable under any circumstances.

The guiding principle of this sprint is: all existing V1 functionality must continue to work exactly as before. Billing, receipts, stock deduction, order lifecycle, KOT flow, menu management, infrastructure canvas, analytics, and audit logs must all continue to work without regressions. Every change made in this sprint is additive or wraps existing logic with branch-scoping — nothing is removed.

---

## Part 0 — Architecture Decision: Single Database, Branch-Scoped Data

The system uses a single SQLite database. Do not create separate databases per branch. Do not create dynamic tables per branch. Every relevant table already has or will be given a branch_id column. Every single database query in the entire application must include a WHERE branch_id = :active_branch_id clause. This is non-negotiable and must be enforced without exception across every module.

The active branch context is determined at runtime from the authenticated user's session. The branch_id is embedded in the JWT payload along with the user's role and permissions. Every API request handler reads the branch_id from the verified JWT and uses it to scope all database queries. No API endpoint may return or modify data from a branch other than the one in the JWT, with the sole exception of super-admin endpoints that explicitly operate across branches.

---

## Part 1 — Database Schema Changes

### 1.1 New Table: branches

Create a new table called branches with the following columns: id as TEXT PRIMARY KEY (UUID, not integer autoincrement — branch IDs are UUIDs for global uniqueness), name as TEXT NOT NULL, code as TEXT UNIQUE NOT NULL (a short uppercase identifier like AMD, BLR, MUM — used as the prefix in receipt numbers), address as TEXT NULLABLE, phone as TEXT NULLABLE, email as TEXT NULLABLE, target_sales as INTEGER DEFAULT 0 (stored in paise — the daily sales target for this branch used by the Dashboard color indicator), is_active as INTEGER DEFAULT 1, created_at, updated_at.

### 1.2 Add branch_id to All Relevant Tables

Run a new Drizzle migration that adds branch_id as TEXT NOT NULL to the following tables. For the migration to succeed on an existing database with existing rows, the migration must first add the column as NULLABLE, populate all existing rows with the default branch UUID (created in Part 2 migration seed), then apply a NOT NULL constraint. Add the column in this exact order to all tables listed:

Orders module: orders, order_items, kot_batches, kot_batch_items.
Receipts module: receipts, receipt_versions.
Menu module: categories, items, variants, modifiers.
Stock module: ingredients, stock_ledger, wastage_log.
Auth module: users, roles, role_permissions.
Customer module: customers.
Infrastructure module: floors, sections, restaurant_tables, banquets, banquet_bookings.
Notices module: notices.
Sync module: sync_events.
Discounts module: discounts, coupons.

Note: The outlet_config table does NOT get a branch_id column — it remains a single-row global configuration table. Branch-specific configuration (target_sales, name, address, etc.) lives on the branches table.

### 1.3 Modify the users Table

Add a branch_id column to users as described above. Additionally add a is_super_admin column as INTEGER DEFAULT 0. Only the original Admin account created during the first-time setup wizard has is_super_admin = 1. Super admin users have branch_id set to NULL since they belong to no specific branch and can access all branches.

Change the unique constraint on the username column. Remove the global UNIQUE constraint on username alone. Replace it with a composite UNIQUE constraint on (username, branch_id). This allows two different branches to each have a staff member with the username "cashier1" without conflict. For super admin accounts where branch_id is NULL, enforce uniqueness on username alone since NULL branch_id cannot be part of a composite unique constraint in SQLite — enforce this at the application layer.

### 1.4 Modify roles and role_permissions Tables

Add branch_id to both roles and role_permissions. Each branch manages its own roles and permission assignments independently. The four default roles (Admin, Cashier, Waiter, Kitchen Staff) are seeded per branch when a new branch is created — each branch gets its own copy of the default roles with the same permissions.

Add an optional role_key column to roles as TEXT NULLABLE. This stores a standardized key like WAITER, CASHIER, ADMIN, KITCHEN_STAFF. This is used for Smart Branch Rebuild to map roles across branches in future versions. For now populate it during default role seeding.

### 1.5 Modify Receipt Number Generation

The receipt number format changes from YYYY-MM-DD-XXXXX to BRANCH_CODE-YYYY-MM-DD-XXXXX. For example AMD-2026-04-09-00001. The daily sequence counter is scoped per branch per day — each branch has its own counter that resets at midnight. Update the receipt generation transaction in Sprint 12's POST /api/orders/:id/bill endpoint to use this new format and scope the sequence query to the active branch_id.

### 1.6 New Database Indexes

Add the following indexes for query performance: idx_orders_branch_status on orders(branch_id, status, created_at), idx_receipts_branch_created on receipts(branch_id, created_at), idx_categories_branch on categories(branch_id, is_active), idx_items_branch on items(branch_id, is_active), idx_ingredients_branch on ingredients(branch_id, is_active), idx_users_branch on users(branch_id, is_active), idx_customers_branch on customers(branch_id), idx_floors_branch on floors(branch_id), idx_audit_branch on audit_logs(branch_id, created_at).

Add branch_id to the audit_logs table as well and include it in every audit log entry written throughout the application.

---

## Part 2 — V1 to V2 Migration: Preserving All Existing Data

The migration must run automatically on app startup via the Drizzle migration runner, exactly like all previous migrations. It must be idempotent — safe to run multiple times.

The migration performs these steps in order:

Step 1: Create the branches table if it does not exist.

Step 2: Check whether any rows exist in the branches table. If branches already exist, skip all remaining steps — the migration has already run.

Step 3: Generate a UUID for the default branch. Insert one row into branches with name = "Main Branch", code = "MAIN", and is_active = 1. Store this UUID.

Step 4: Add the branch_id column to all tables listed in Part 1.2 as NULLABLE initially.

Step 5: UPDATE every row in every affected table to set branch_id = the default branch UUID generated in Step 3.

Step 6: Set is_super_admin = 1 on the user who was created during the original first-time setup wizard (the first user with role Admin — identify by the lowest id in the users table).

Step 7: Set branch_id = NULL on that super admin user (super admin belongs to no specific branch).

Step 8: Apply NOT NULL constraint on branch_id for all affected tables except users (where branch_id remains NULLABLE for super admin accounts).

Step 9: Seed the four default roles for the Main Branch with the same permissions as the V1 default roles. Assign all existing non-super-admin users to the Main Branch.

Step 10: Update the receipt number format for all existing receipts to prepend "MAIN-" to their existing receipt numbers. This maintains the audit chain for historical records while conforming to the new format.

After migration, the entire V1 dataset is intact, scoped to Main Branch, and the super admin account can access it.

---

## Part 3 — Super Admin Account: Capabilities and Restrictions

The super admin is identified by is_super_admin = 1 in the users table. There is exactly one super admin account in the system — the original admin created during the first-time setup wizard. A second super admin cannot be created through any UI flow. This rule must be enforced at the API layer.

The super admin's capabilities are:

Creating, editing, activating, and deactivating branches.
Accessing the Branch Management System module inside Restaurant Settings.
Switching the active branch context.
Accessing the branch comparison analytics table showing all branches side by side.
Performing Smart Branch Rebuild when creating a new branch.

The super admin's restrictions are:

The super admin cannot create orders, manage menus, manage staff, or perform operational actions directly. They must switch into a specific branch context first to perform operational work. While in branch context, the super admin has full Admin-level permissions for that branch.
The super admin cannot be deactivated, have their role changed, or have their is_super_admin flag removed through any UI flow.

---

## Part 4 — Authentication Flow Changes

### 4.1 Login Screen Update

The login screen currently shows username and password fields. The flow now differs based on whether the user is a super admin or a branch staff member.

For super admin login: the user enters their username and password. The system detects is_super_admin = 1 after credential verification. Instead of immediately entering the app, show a Branch Selection Screen. The Branch Selection Screen shows all active branches as selectable cards. Each card shows the branch name, code, and address. The super admin selects a branch and clicks "Enter Branch" to proceed into the app with that branch as the active context. Provide a "Go to Branch Management" option that enters the app in super-admin-only mode without selecting a specific branch — this mode only allows access to the BMS module and nothing else.

For branch staff login: the user enters their username and password. The system looks up the user by username and branch_id. Since multiple branches may have users with the same username, the login screen must first ask for the branch code or provide a branch selector before the username/password step, so the system knows which branch's user table to search in. Implement this as follows: add a Branch Code field above the username field on the login screen. The staff member enters their branch code (e.g. AMD), then their username and password. The system resolves the branch by code, then authenticates against that branch's users. On success, the JWT contains the branch_id. No branch selection screen is shown for branch staff — they enter the app directly.

Alternatively: implement an auto-detect flow where the staff member enters their username and the system searches all active branches for a matching username. If found in exactly one branch, proceed to password entry. If found in multiple branches (same username exists in multiple branches), show a branch selector to disambiguate. If found in zero branches, show the standard "invalid credentials" error. Choose whichever approach is cleaner to implement.

### 4.2 JWT Changes

The JWT payload must now include branch_id (the UUID of the active branch, or null for super admin without branch context), branch_code (the short code like AMD), and branch_name (the display name). These values are available in the Zustand auth store after login and are used throughout the app for display and query scoping.

### 4.3 Branch Switching

Branch switching is only available to the super admin. It is accessible from the Branch Management System module (described in Part 6). When the super admin switches branches, the following happens in order:

A full session reset is performed: the current JWT is invalidated by calling POST /api/auth/logout to delete the session server-side. A new JWT is issued for the same super admin user but with the newly selected branch_id in the payload. The new JWT is stored in localStorage. The Zustand auth store is updated with the new branch context. The entire React application re-renders from scratch — use a hard reload (window.location.reload()) rather than a soft re-render to guarantee all cached data, Zustand stores, and Socket.io state are completely fresh. After reload, the app starts on the Dashboard for the newly selected branch.

Before switching, check whether there are any active orders or pending KOT batches in the current branch. If yes, show a ConfirmationModal warning: "There are active orders in this branch. Switching branch will not affect those orders, but you will need to return to this branch to complete them. Continue?" This is a warning only — the switch can still proceed.

---

## Part 5 — Active Branch Indicator in UI

The active branch name and code must always be visible in the application while the user is logged in. Place the branch indicator in the Profile section at the bottom of the sidebar, between the restaurant logo/name and the logged-in user's name.

The branch indicator shows: a small building icon (Building2 from lucide-react) followed by the branch name in white text at 12px and the branch code in a small badge using the blue color (#7EC8E3) at 10px. For example: the building icon, then "Ahmedabad Main" in white, then an "AMD" badge in blue.

For the super admin while in branch context, show the branch indicator exactly as above.

For the super admin in the no-branch global mode (BMS-only access), show: "Global View" in muted text with no badge.

The branch indicator updates immediately when the branch context changes (after the app reload on branch switch). It must never show stale branch information. Read from the Zustand auth store which is freshly populated on every login and app reload.

---

## Part 6 — Branch Management System Module in Restaurant Settings

The BMS is a new sub-section inside the Restaurant Settings page, accessible only to the super admin. Add "Branch Management" as a new item in the Restaurant Settings left sub-navigation panel, positioned at the top of the list above System Configuration. Show a lock icon beside it for non-super-admin users — they see the item in the menu but clicking it shows an access denied message: "This section is only accessible to the system administrator."

### 6.1 Branch List View

The default view in the BMS sub-section shows a table of all branches (active and inactive). Each row shows: branch name, branch code badge, address in muted text, phone, target sales formatted in the outlet currency, active/inactive status badge, and action buttons.

Action buttons per row: Edit (pencil icon), Activate/Deactivate toggle button, and a Switch to Branch button (arrow icon) that triggers the branch switching flow. The Switch to Branch button is only shown when the super admin is not already in that branch's context.

A Create New Branch button using the accent color appears in the top right of the BMS view.

### 6.2 Create New Branch Flow

Clicking Create New Branch opens a multi-step modal:

Step 1 — Branch Details: Branch Name (TextInput, required), Branch Code (TextInput, required, automatically uppercased, max 6 characters, validated unique against existing codes), Address (TextInput, optional), Phone (TextInput, optional), Email (TextInput, optional), Daily Sales Target (NumberInput, optional, in the outlet currency, converted to paise before storing).

Step 2 — Smart Branch Rebuild: Show a toggle labeled "Copy menu from an existing branch." Default: off. If toggled on, show a SelectInput listing all active branches. The selected branch's menu (categories, items, variants, modifiers, recipe_ingredients, modifier_ingredients) will be copied into the new branch with new IDs. Show a description: "This will copy the complete menu structure from the selected branch into the new branch. Stock, orders, staff, tables, and layout will not be copied. The new branch will start fresh for all operational data."

Step 3 — Initial Admin Account: Since every branch needs at least one staff member who can log in, prompt for an initial branch Admin account. Fields: Full Name, Username (validated unique within this branch's namespace), Password, Confirm Password. This creates the first Admin-role user for the new branch.

A Create Branch button on Step 3. On submit, call POST /api/branches with all collected data including the smart rebuild flag and selected source branch. The creation flow on the server performs the following in a single database transaction: insert the branch row, seed the four default roles for this branch with their default permissions, create the initial Admin user assigned to this branch, and if smart rebuild is enabled, copy the menu data from the source branch with new IDs as described in Part 7. On success, show a success toast: "Branch '[name]' created successfully." and return to the branch list.

### 6.3 Edit Branch

Clicking Edit on a branch row opens a modal pre-filled with all branch details. All fields can be updated. Saving calls PUT /api/branches/:id. Creates an audit log entry BRANCH_UPDATED.

### 6.4 Activate and Deactivate Branch

Deactivating a branch is only allowed if: the branch has no active orders (status PENDING, IN_PROCESS, or COMPLETED) and no unpaid receipts (payment_status = NOT_PAID). Check both conditions server-side before proceeding. If either condition fails, return an error and show it to the super admin: "This branch cannot be deactivated because it has [N] active orders and/or [N] unpaid receipts. Please resolve them before deactivating."

When deactivation is confirmed, set is_active = 0 on the branch. Staff belonging to this branch can no longer log in — enforce this by checking branch.is_active in the login flow and returning a specific error: "This branch is currently inactive. Please contact your system administrator."

Reactivation sets is_active = 1 and immediately allows staff of that branch to log in again. Creates audit log entries BRANCH_DEACTIVATED and BRANCH_ACTIVATED.

### 6.5 Branch Comparison Analytics

Below the branch list table, show a Branch Analytics summary section with the heading "Branch Performance" in the yellow color.

Show a date range filter (Today and Custom date range presets) above the analytics table.

The analytics table shows one row per branch with these columns: Branch Name, Branch Code, Total Orders (count of non-cancelled orders in the selected date range), Total Sales (sum of total_amount from non-void receipts in the selected date range), Target Sales (from branch.target_sales), Goal Reached (a green checkmark badge if total sales >= target sales for the selected date range, red X badge if not), and a View Details link that switches the active branch context and navigates to the Analytics module for that branch.

The data is fetched from GET /api/branches/analytics with the date range parameters. Compute the data server-side using indexed queries scoped across all branches. This is the only analytics endpoint that queries across multiple branches simultaneously — it is only callable by the super admin.

---

## Part 7 — Smart Branch Rebuild Logic

When creating a new branch with Smart Branch Rebuild enabled, the server must perform the following copy operation inside the same database transaction that creates the branch:

Fetch all active categories from the source branch ordered by sort_order. For each category, insert a new row with a new auto-incremented id, the new branch_id, and all other fields (name, sort_order, is_active) identical to the source. Build a mapping: source_category_id → new_category_id.

Fetch all active items from the source branch. For each item, insert a new row with a new id, the new branch_id, and the mapped category_id (use the category mapping built above). Build a mapping: source_item_id → new_item_id.

Fetch all active variants from the source branch. For each variant, insert a new row with a new id, the new branch_id, and the mapped item_id. Build a mapping: source_variant_id → new_variant_id.

Fetch all active modifiers from the source branch. For each modifier, insert a new row with a new id, the new branch_id, and the mapped item_id.

Fetch all recipe_ingredients from the source branch. For each row, insert a new row using the mapped variant_id. The ingredient_id is NOT remapped — ingredients are branch-specific and the new branch has no ingredients yet. Store ingredient_id = null or skip recipe_ingredient rows where no equivalent ingredient exists in the new branch. Add a code comment explaining that recipe ingredients reference ingredient IDs from the source branch which do not exist in the new branch — the Admin will need to recreate the ingredient list and relink recipes in the new branch separately.

Do not copy modifier_ingredients for the same reason.

Return the copy summary to the frontend: "Copied [N] categories, [N] items, [N] variants, [N] modifiers. Note: Recipe ingredient links have been cleared and will need to be reconfigured in the Stock module."

Show this summary in the success toast after branch creation.

---

## Part 8 — Branch Context Middleware on the Server

Create a new Express middleware called branchContextMiddleware. This middleware runs on every API request after the auth middleware. It does the following:

Reads the branch_id from the JWT payload (already attached to req by the auth middleware).

Fetches the branch record from the database using branch_id and verifies that the branch is_active = 1. If the branch is inactive, return a 403 error: "Your assigned branch is currently inactive. Please contact your system administrator."

For super admin requests where branch_id is null (global mode), skip the branch validation step.

Attaches the full branch object to req.branch so all route handlers can access branch.id, branch.code, branch.name, and branch.target_sales without re-fetching.

Apply this middleware globally to all /api routes except /api/auth/login, /api/auth/pin-login, /api/setup/status, and /api/setup/complete.

### 8.1 Enforcing branch_id in Every Query

Every database query that reads or writes operational data must now include branch_id scoping. This is the most tedious but most critical part of this sprint. Go through every existing API route handler in the codebase and update every Drizzle query to include .where(eq(table.branch_id, req.branch.id)) or equivalent. Do this for every route handler in the following modules: orders, receipts, menu, stock, customers, infrastructure, analytics, discounts, coupons, notices, audit_logs, staff, roles.

For the POS data cache (GET /api/menu/pos-data built in Sprint 8), the cache must now be keyed by branch_id in addition to any other cache key. The in-memory cache Map must use branch_id as part of the key so each branch has its own separate POS data cache. Cache invalidation on MENU_CHANGED events must only invalidate the cache for the branch that emitted the event.

For the Analytics module cache (Sprint 17), scope the cache similarly — each branch has its own analytics cache entries.

---

## Part 9 — Socket.io Branch Scoping

The Socket.io server currently uses emitToAll, emitToUser, and emitToRole utility functions from Sprint 6. All of these must now be branch-scoped.

Update the server-side user-socket Map (built in Sprint 6) to also store the branch_id of each connected socket. When a socket authenticates via the AUTHENTICATE event, store: socket.id → { user_id, branch_id, role_id }.

Update the emitToAll function to accept an optional branch_id parameter. When branch_id is provided, emit only to sockets whose stored branch_id matches. Rename this to emitToBranch(branch_id, eventName, payload) and use it everywhere instead of the old emitToAll. Update all existing Sprint 6 through Sprint 21 event emissions to use emitToBranch(req.branch.id, ...) instead of emitToAll(...). This ensures ORDER_CREATED events for Branch A do not appear on devices connected to Branch B.

Keep emitToAll as a function that broadcasts to absolutely all connected sockets regardless of branch — use this only for super-admin-level events like INFRASTRUCTURE_UPDATED when it affects all branches, or for system-level events.

For the branch analytics real-time updates, emit a BRANCH_STATS_UPDATED event to the super admin's socket only when a receipt is generated in any branch. This keeps the branch comparison analytics table live for the super admin.

---

## Part 10 — First-Time Setup Wizard Update

The first-time setup wizard (Sprint 3) must be updated to also create the first branch as part of the onboarding flow.

Add Step 0 before the existing Step 1 as the very first step of the wizard. Step 0 is titled "Create Your First Branch" and asks for: Branch Name (required, placeholder "e.g. Main Branch, Ahmedabad Outlet"), Branch Code (required, max 6 uppercase characters, placeholder "e.g. MAIN, AMD"). Add a helper note: "The branch code will appear as a prefix on all invoice numbers for this branch, e.g. AMD-2026-04-09-00001."

The rest of the wizard steps remain identical to V1 (Shop Details, Admin Account, Billing Preferences). On wizard completion, the server creates the branch first and then creates the outlet_config and admin user, setting the admin user's is_super_admin = 1 and branch_id = NULL.

The setup completion endpoint POST /api/setup/complete must be updated to accept the branch name and code and create the branch record before the rest of the setup data.

---

## Part 11 — Staff Management Changes

The Staff Management section in Restaurant Settings (Sprint 5) must now enforce branch scoping.

When the super admin is in a branch context and creates a staff member, that staff member is automatically assigned branch_id = active branch. The branch assignment is not shown as a UI field for normal Admin users — it is always implicit from the active branch context.

The super admin in global mode (no branch context) should not be able to access Staff Management — show a message: "Please switch to a specific branch to manage staff."

Username uniqueness is now per-branch. The uniqueness check endpoint GET /api/staff/check-username must accept a branch_id parameter and check uniqueness within that branch only.

---

## Part 12 — Menu Module Branch Scoping

The Menu module is now branch-scoped. Every category, item, variant, and modifier belongs to exactly one branch. An Admin managing the menu for Branch A cannot see or affect Branch B's menu in any way.

The POS data endpoint GET /api/menu/pos-data is already scoped to the active branch via the branchContextMiddleware and the updated query. No additional changes needed beyond the query update and cache key update described in Part 8.

---

## Part 13 — Infrastructure Module Branch Scoping

Every floor, section, table, and banquet belongs to exactly one branch. The entire canvas in both the Infrastructure module and the Orders module is scoped to the active branch. Switching branches shows a completely different floor plan.

The GET /api/infrastructure/layout endpoint is scoped to the active branch. It returns only the floors, sections, tables, and banquets belonging to req.branch.id.

The save-layout endpoint POST /api/infrastructure/save-layout scopes all writes to the active branch.

---

## Part 14 — Analytics Module Branch Scoping

The Analytics module (Sprint 17) shows data only for the active branch. All six analytics endpoints (overview, sales, top-items, operational, financial-risk, inventory) include branch_id in their queries and in the cache key. The Admin user for Branch A sees only Branch A's analytics.

The super admin in branch context sees only that branch's analytics in the Analytics module. The cross-branch comparison is only available in the BMS sub-section of Restaurant Settings (Part 6.5).

---

## Part 15 — API Endpoints for This Sprint

POST /api/branches — requires is_super_admin = 1. Accepts branch details and optional smart_rebuild object with source_branch_id. Creates branch, seeds default roles, creates initial admin user, optionally runs Smart Branch Rebuild. All in one transaction. Returns the created branch.

GET /api/branches — requires is_super_admin = 1. Returns all branches with is_active status and basic stats (total staff count per branch).

PUT /api/branches/:id — requires is_super_admin = 1. Updates branch details. Creates audit log.

PUT /api/branches/:id/activate — requires is_super_admin = 1. Sets is_active = 1. Creates audit log.

PUT /api/branches/:id/deactivate — requires is_super_admin = 1. Validates no active orders or unpaid receipts. Sets is_active = 0. Creates audit log.

POST /api/auth/switch-branch — requires is_super_admin = 1. Accepts target_branch_id. Invalidates current session. Issues new JWT with new branch context. Returns new token. Frontend stores new token and reloads.

GET /api/branches/analytics — requires is_super_admin = 1. Accepts date_from, date_to. Returns one analytics row per branch with orders count, sales total, target, and goal_reached for each branch. This is the only cross-branch analytics query in the system.

GET /api/branches/:id/check-code — requires authentication. Accepts code parameter. Returns whether the branch code is available.

---

## Part 16 — Audit Logging for BMS

Every BMS action must create an audit_log entry. Add branch_id to the audit_logs table as described in Part 1.2. For BMS-specific audit entries, branch_id may be set to the target branch being acted upon, not the super admin's active branch context. Use the following action strings: BRANCH_CREATED, BRANCH_UPDATED, BRANCH_ACTIVATED, BRANCH_DEACTIVATED, BRANCH_SWITCHED, SMART_REBUILD_EXECUTED.

---

## Part 17 — Sidebar and Navigation Updates

Add the branch indicator to the sidebar Profile panel as described in Part 5. The indicator appears between the restaurant name row and the logged-in user avatar row. It shows the building icon, branch name, and branch code badge.

When the super admin is in global mode (no branch context), show a special indication in the sidebar: the branch indicator shows "Global View" in the muted color. The sidebar navigation items for operational modules (Orders, Receipts, Stock, Analytics, Menu, Customers, Infrastructure) are disabled and greyed out with a tooltip: "Select a branch to access this module." Only Dashboard (showing a global overview) and Restaurant Settings (showing BMS) are accessible in global mode.

---

## Part 18 — What Should Work After This Sprint

After this sprint the following must all work correctly:

A fresh install runs the setup wizard which now includes Step 0 for branch creation. The first branch is created, the outlet is configured, and the super admin account is created. The super admin logs in, selects the branch on the branch selection screen, and enters the app in that branch context. The branch name and code are visible in the sidebar.

Creating a second branch through BMS works end to end. If Smart Branch Rebuild is used, the menu from Branch 1 is available in Branch 2 immediately. Staff members created for Branch 2 can log in by entering Branch 2's code on the login screen.

All existing V1 operations (creating orders, sending KOT, billing, generating receipts, managing stock, viewing analytics) work exactly as before, now scoped to the active branch. Receipts for Branch AMD generate receipt numbers in the format AMD-2026-04-09-00001.

The super admin can switch from Branch AMD to Branch BLR. The app fully reloads. The branch indicator in the sidebar updates to show BLR's name and code. The Orders module shows BLR's tables. The Menu module shows BLR's menu. The Analytics module shows BLR's data.

A Socket.io event (like ORDER_CREATED) emitted by a device on Branch AMD does not appear on devices connected to Branch BLR.

The Branch Analytics table in BMS shows a live comparison of all branches with their total sales, target sales, and goal status for the selected date range.

---

## Part 19 — Rules and Constraints

Never hard delete branches. Only activate and deactivate. All branch data is permanent.

The is_super_admin flag can never be set to 1 through any UI flow after the initial setup. Enforce this at the API layer — the POST /api/staff and PUT /api/staff/:id endpoints must reject any request that attempts to set is_super_admin = 1.

All financial data (orders, receipts, stock ledger) must remain intact when a branch is deactivated. Deactivation is an operational pause, not a data deletion.

All database transactions that create, bill, or cancel orders must include branch_id in every INSERT. This is enforced by the branchContextMiddleware attaching req.branch.id to every request.

The Smart Branch Rebuild is a one-time operation performed only during new branch creation. There is no standalone "sync menu from another branch" feature — that is deferred to a future version.

The outlet_config table remains a single global row and is not branch-scoped. Settings like timezone, currency, and GST number are system-wide. Branch-specific settings (name, address, target sales) live on the branches table.

Do not break the Local Sync Server architecture from Sprint 18. The sync_events table now includes branch_id. The background sync processing job must scope sync_events queries to the active branch. The Socket.io branch scoping from Part 9 ensures that each branch acts as an independent real-time domain.
