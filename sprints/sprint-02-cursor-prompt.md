# Sprint 2 — Database Schema: Full Migration Setup
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 2. Sprint 1 has already been completed — the Electron shell, Express server, SQLite connection, Drizzle ORM, React app shell, sidebar, top bar, and folder structure are all in place.

In this sprint your job is to define the complete database schema for the entire application using Drizzle ORM, write and run all migrations, and seed the database with the default data that the app needs to function from day one. Every single table that the application will ever need must be defined in this sprint. Future sprints will write the API routes and business logic that read from and write to these tables — but the tables themselves, their columns, their constraints, their indexes, and their relationships must all exist after this sprint is complete.

Read this entire prompt carefully before writing a single line of code. The schema is the most critical foundation of the application. Getting it wrong here will break everything built on top of it.

---

## General Schema Rules — Apply to Every Table

These rules apply universally to every table in the schema without exception:

Every table uses snake_case for all table names and column names.

Every table has a primary key column named id of type INTEGER with AUTOINCREMENT.

Every table has a created_at column of type TEXT (stored as ISO 8601 datetime string) with a default value of the current timestamp. Tables that represent mutable entities (things that can be edited after creation) must also have an updated_at column of type TEXT with a default of current timestamp.

Soft deletes are implemented using boolean flag columns named is_active or is_deleted depending on context. These are stored as INTEGER (0 or 1) in SQLite since SQLite has no native BOOLEAN type. Default is 1 (active/not deleted).

All monetary values — prices, totals, amounts, charges, discounts — are stored as INTEGER representing the value multiplied by 100 (paise). For example, ₹150.00 is stored as 15000. This eliminates all floating-point precision errors in billing calculations. This rule applies to every single monetary column in every table without exception.

All quantity values for ingredients and stock are stored as REAL (floating point) because ingredient quantities like 1.5 kg or 750.5 ml need decimal precision.

Foreign key constraints must be defined explicitly on all FK columns. Enable foreign key enforcement in SQLite with PRAGMA foreign_keys = ON immediately after the database connection is established (add this to the existing database initialization code from Sprint 1 alongside the WAL and synchronous pragmas).

---

## Schema Organization

Organize the Drizzle schema into separate files grouped by domain. Do not put everything in one giant file. Create the following schema files:

- A schema file for authentication and RBAC tables (users, roles, role_permissions, sessions)
- A schema file for outlet configuration tables (outlet_config, payment_modes, additional_charges, custom_fields)
- A schema file for table management (restaurant_tables)
- A schema file for menu tables (categories, items, variants, modifiers)
- A schema file for stock and ingredient tables (ingredients, recipe_ingredients, modifier_ingredients, stock_ledger, wastage_log)
- A schema file for order tables (orders, order_items, order_item_modifiers, kot_batches, kot_batch_items)
- A schema file for receipt tables (receipts, receipt_versions)
- A schema file for discount and coupon tables (discounts, coupons)
- A schema file for customer tables (customers)
- A schema file for notice tables (notices)
- A schema file for audit log tables (audit_logs)
- A schema file for sync event tables (sync_events)

Create a single index file that imports and re-exports everything from all schema files. This index is what gets imported by the database connection and all route files.

---

## Table Definitions

Define every table exactly as specified below. For each table, the column name, data type, constraints, and purpose are described. Implement them precisely.

---

### Authentication & RBAC Tables

**users table** — stores all staff accounts including the Admin

Columns: id (primary key), name (text, not null — display name shown in UI), username (text, unique, not null — used for login), password_hash (text, not null — bcrypt hash of the password), role_id (integer, foreign key referencing roles.id — the staff member's assigned role), is_active (integer, default 1 — 0 means the account is deactivated, staff cannot log in), pin (text, nullable — optional 4 to 6 digit PIN for quick PIN-based login), created_at, updated_at.

**roles table** — defines the available roles in the system

Columns: id (primary key), name (text, unique, not null — e.g. Admin, Cashier, Waiter, Kitchen Staff), is_default (integer, default 0 — 1 means this is a built-in role that cannot be deleted), created_at.

Note: roles do not have an updated_at because role names rarely change and edits are tracked via audit logs.

**role_permissions table** — maps which permissions are granted to which role. This is a many-to-many relationship between roles and permission flags.

Columns: id (primary key), role_id (integer, not null, foreign key referencing roles.id), permission (text, not null — a permission flag string such as CAN_CREATE_ORDER or ACCESS_DASHBOARD), granted (integer, default 1 — 1 means the permission is granted, 0 means it is explicitly revoked).

Add a unique constraint on the combination of role_id and permission so that the same permission cannot be listed twice for the same role.

**sessions table** — tracks active login sessions for JWT invalidation

Columns: id (primary key), user_id (integer, not null, foreign key referencing users.id), token_hash (text, not null — SHA-256 hash of the JWT token, used to invalidate specific sessions), expires_at (text, not null — ISO datetime when this session expires), device_id (text, nullable — identifies which device this session belongs to, used for multi-device tracking), created_at.

---

### Outlet Configuration Tables

**outlet_config table** — stores the restaurant's configuration. Only one row will ever exist in this table.

Columns: id (primary key), shop_name (text, not null), business_type (text, not null — one of DINE_IN, QSR, or CLOUD_KITCHEN), currency_symbol (text, not null — e.g. ₹), currency_code (text, not null — e.g. INR), timezone (text, not null — e.g. Asia/Kolkata), gstin (text, nullable — the restaurant's GST identification number), fssai_number (text, nullable — food safety license number), address (text, nullable), phone (text, nullable), email (text, nullable), logo_path (text, nullable — local file system path to the restaurant's logo image), tax_mode (text, not null, default EXCLUSIVE — either INCLUSIVE meaning tax is included in displayed prices, or EXCLUSIVE meaning tax is added on top), tax_calc_mode (text, not null, default ON_DISCOUNTED — either ON_DISCOUNTED meaning tax is calculated after discount is applied, or ON_SUBTOTAL meaning tax is calculated before discount), gst_rate (integer, not null, default 500 — stored as percentage multiplied by 100, so 5% is stored as 500 and 18% is stored as 1800), branch_id (text, not null — a UUID that serves as the identifier for this outlet, used as a safety key for future multi-branch support), setup_complete (integer, default 0 — 0 means the first-time setup wizard has not been completed, 1 means it has), daily_sales_target (integer, nullable — target sales amount stored in paise, used by the Dashboard color indicator), updated_at.

Note: outlet_config does not need created_at since there is always exactly one row that is set up during onboarding.

**payment_modes table** — configurable payment methods available at billing time

Columns: id (primary key), name (text, unique, not null — e.g. Cash, Card, UPI), is_active (integer, default 1), sort_order (integer, default 0 — controls display order in billing UI), created_at, updated_at.

**additional_charges table** — configurable charges that are added to bills such as service charge or packaging fee

Columns: id (primary key), name (text, not null — e.g. Service Charge, Packaging Fee), charge_type (text, not null — either PERCENTAGE or FLAT), value (integer, not null — stored times 100), is_active (integer, default 1), apply_to (text, not null, default ALL — one of ALL, TAKEAWAY, DELIVERY, or DINE_IN, controls which order types this charge is applied to), created_at, updated_at.

**custom_fields table** — admin-defined extra fields that appear on order creation forms or customer creation forms

Columns: id (primary key), field_name (text, not null — label shown in the UI), field_type (text, not null — one of TEXT, NUMBER, DATE, or BOOLEAN), applies_to (text, not null — either ORDER or CUSTOMER), is_required (integer, default 0 — if 1 the field must be filled before saving), is_active (integer, default 1), created_at.

---

### Table Management

**restaurant_tables table** — physical tables in the restaurant

Columns: id (primary key), name (text, not null — display name such as Table 1 or Table A), seats (integer, default 4 — seating capacity), is_active (integer, default 1 — 0 means the table has been soft-deleted), created_at.

---

### Menu Tables

**categories table** — top-level groupings of menu items such as Starters, Mains, Beverages

Columns: id (primary key), name (text, not null), sort_order (integer, default 0 — controls display sequence in the menu), is_active (integer, default 1), created_at, updated_at.

**items table** — the base menu product definitions. An item always belongs to exactly one category.

Columns: id (primary key), category_id (integer, not null, foreign key referencing categories.id), name (text, not null), is_taxable (integer, default 1 — if 1, GST is applied to this item during billing), show_in_menu (integer, default 1 — if 0 this is an internal stock item only, never shown to staff in the POS ordering screen), is_active (integer, default 1), sort_order (integer, default 0), created_at, updated_at.

**variants table** — the sellable, priceable versions of an item. Every item must have at least one variant before it appears in the POS. For example, Pizza can have variants Small, Medium, and Large each with their own price.

Columns: id (primary key), item_id (integer, not null, foreign key referencing items.id), name (text, not null — variant display name), price (integer, not null — stored in paise, must be greater than 0, enforce with a CHECK constraint: CHECK(price > 0)), is_active (integer, default 1), sort_order (integer, default 0), has_recipe (integer, default 0 — set to 1 when recipe ingredients have been configured for this variant), created_at, updated_at.

Add a unique constraint on the combination of item_id and name so two variants of the same item cannot have the same name.

**modifiers table** — optional add-ons assigned at the item level. For example, Extra Cheese can be a modifier on the Pizza item. Modifiers apply to all variants of the item they belong to.

Columns: id (primary key), item_id (integer, not null, foreign key referencing items.id), name (text, not null — e.g. Extra Cheese, No Onions), price (integer, default 0 — stored in paise, 0 means the modifier is free), is_active (integer, default 1), created_at.

---

### Stock & Ingredient Tables

**ingredients table** — the master list of raw ingredients used in recipes and tracked in stock

Columns: id (primary key), name (text, unique, not null — e.g. Tomato, All-Purpose Flour), unit (text, not null — one of grams, ml, pcs, kg, or litre — this determines how the ingredient is measured), current_stock (real, default 0 — the real-time quantity currently available), low_stock_threshold (real, default 0 — when current_stock falls below this value a low stock alert is triggered), is_active (integer, default 1), created_at, updated_at.

**recipe_ingredients table** — maps which ingredients are consumed when a specific variant is sold. This is the recipe definition for each variant.

Columns: id (primary key), variant_id (integer, not null, foreign key referencing variants.id), ingredient_id (integer, not null, foreign key referencing ingredients.id), quantity (real, not null — the amount of the ingredient consumed per one unit of this variant sold, must be greater than 0, enforce with CHECK(quantity > 0)).

Add a unique constraint on the combination of variant_id and ingredient_id so the same ingredient cannot appear twice in the same recipe.

**modifier_ingredients table** — maps which ingredients are consumed when a specific modifier is applied to an order item

Columns: id (primary key), modifier_id (integer, not null, foreign key referencing modifiers.id), ingredient_id (integer, not null, foreign key referencing ingredients.id), quantity (real, not null, CHECK(quantity > 0)).

Add a unique constraint on the combination of modifier_id and ingredient_id.

**stock_ledger table** — the complete immutable audit trail of every stock change. Every time stock goes up or down for any reason, a new row is inserted here. Rows are never updated or deleted.

Columns: id (primary key), ingredient_id (integer, not null, foreign key referencing ingredients.id), entry_type (text, not null — one of INWARD meaning stock was added, DEDUCTION meaning stock was consumed by an order, WASTAGE meaning stock was manually logged as wasted, or ADJUSTMENT meaning an admin manually corrected the stock level), quantity_change (real, not null — positive number for inward, negative number for deduction or wastage), stock_before (real, not null — snapshot of current_stock before this entry was applied), stock_after (real, not null — snapshot of current_stock after this entry was applied), reference_type (text, nullable — either ORDER, WASTAGE_LOG, or MANUAL indicating what triggered this entry), reference_id (integer, nullable — the order_id or wastage_log_id that caused this entry), performed_by (integer, not null, foreign key referencing users.id — who triggered this change), notes (text, nullable — optional explanation), created_at.

Note: stock_ledger has no updated_at because ledger entries are immutable once written.

**wastage_log table** — records manual wastage entries made by kitchen staff

Columns: id (primary key), ingredient_id (integer, not null, foreign key referencing ingredients.id), quantity (real, not null, CHECK(quantity > 0)), reason (text, nullable — the reason for wastage such as Dropped, Expired, Burnt, or Customer Return), logged_by (integer, not null, foreign key referencing users.id), created_at.

---

### Order Tables

**orders table** — the master record for every order placed in the restaurant

Columns: id (primary key), order_type (text, not null — one of DINE_IN, TAKEAWAY, or DELIVERY), status (text, not null, default PENDING — one of PENDING, IN_PROCESS, COMPLETED, CANCELLED, or BILLED), table_id (integer, nullable, foreign key referencing restaurant_tables.id — only populated for DINE_IN orders), customer_id (integer, nullable, foreign key referencing customers.id — optional link to a customer profile), customer_name (text, nullable — quick name entry that does not require a full customer profile), customer_phone (text, nullable), delivery_person (text, nullable — name of the delivery person, only used for DELIVERY orders), token_number (integer, nullable — QSR daily sequential token number displayed to the customer), created_by (integer, not null, foreign key referencing users.id — the staff member who created the order), completed_at (text, nullable — timestamp when the order was marked COMPLETED), cancelled_at (text, nullable), cancelled_by (integer, nullable, foreign key referencing users.id), cancel_reason (text, nullable), tax_calc_mode_snapshot (text, not null — snapshot of the tax calculation mode from outlet_config at the moment the order was created, so billing cannot be affected by future settings changes), branch_id (text, not null — copied from outlet_config at order creation time), created_at, updated_at.

**order_items table** — the individual line items within an order. Price and product details are snapshotted at the moment the item is added so future menu changes never affect existing orders.

Columns: id (primary key), order_id (integer, not null, foreign key referencing orders.id), variant_id (integer, not null, foreign key referencing variants.id), item_name_snapshot (text, not null — the item name at the time of adding to the order), variant_name_snapshot (text, not null — the variant name at the time of adding), price_snapshot (integer, not null — the variant price in paise at the time of adding), is_taxable_snapshot (integer, not null — the item's taxability flag at the time of adding), quantity (integer, not null, CHECK(quantity > 0)), notes (text, nullable — kitchen-only notes for this specific line item, printed on KOT but not on customer invoice), kot_sent_at (text, nullable — timestamp when this item was included in a sent KOT batch), created_at.

**order_item_modifiers table** — the modifiers applied to a specific order item line. Modifier details are also snapshotted at the time of adding.

Columns: id (primary key), order_item_id (integer, not null, foreign key referencing order_items.id), modifier_id (integer, not null, foreign key referencing modifiers.id), modifier_name_snapshot (text, not null), price_snapshot (integer, not null — modifier price in paise at time of adding), quantity (integer, not null, default 1 — supports selecting the same modifier multiple times, e.g. double cheese sets this to 2).

**kot_batches table** — each time a waiter taps Send KOT, a new batch is created grouping the items sent in that dispatch

Columns: id (primary key), order_id (integer, not null, foreign key referencing orders.id), sent_by (integer, not null, foreign key referencing users.id), sent_at (text, not null, default current timestamp), delivery_status (text, not null, default SENT — one of SENT, DELIVERED, FAILED, or QUEUED), retry_count (integer, default 0 — incremented each time the system retries a failed KOT delivery).

**kot_batch_items table** — maps which specific order_items were included in which KOT batch

Columns: id (primary key), kot_batch_id (integer, not null, foreign key referencing kot_batches.id), order_item_id (integer, not null, foreign key referencing order_items.id).

---

### Receipt Tables

**receipts table** — the financial record generated when a bill is produced. One receipt per order. Receipts are immutable once locked.

Columns: id (primary key), receipt_number (text, unique, not null — format YYYY-MM-DD-XXXXX where XXXXX is a 5-digit zero-padded daily counter), order_id (integer, unique, not null, foreign key referencing orders.id — the UNIQUE constraint enforces that exactly one receipt can exist per order), version (integer, not null, default 1 — incremented each time the receipt is reopened and re-billed), status (text, not null, default LOCKED — one of LOCKED, REOPENED, or VOID), payment_status (text, not null, default NOT_PAID — either PAID or NOT_PAID), payment_mode_id (integer, nullable, foreign key referencing payment_modes.id — which payment mode was used), subtotal (integer, not null — sum of all line item totals in paise before any discount or tax), tax_amount (integer, not null, default 0 — GST amount in paise), discount_amount (integer, not null, default 0 — total discount applied in paise), discount_type (text, nullable — one of FLAT, PERCENTAGE, or COUPON), discount_value (integer, nullable — the raw discount input value in paise), coupon_code (text, nullable — if a coupon was used, the coupon code string is stored here for reporting), additional_charges_amount (integer, not null, default 0 — sum of all additional charges in paise), round_off_amount (integer, not null, default 0 — the ceiling rounding difference in paise, always positive), total_amount (integer, not null — the final amount payable by the customer in paise after all calculations and rounding), billed_by (integer, not null, foreign key referencing users.id), billed_at (text, not null — timestamp when the bill was generated), reopened_by (integer, nullable, foreign key referencing users.id), reopened_at (text, nullable), voided_by (integer, nullable, foreign key referencing users.id), voided_at (text, nullable), void_reason (text, nullable), branch_id (text, not null), created_at.

**receipt_versions table** — stores a full JSON snapshot of a receipt every time it is locked after a reopen. This creates the complete audit chain.

Columns: id (primary key), receipt_id (integer, not null, foreign key referencing receipts.id), version_number (integer, not null), snapshot_json (text, not null — the complete receipt state serialized as JSON at the time of locking, including all line items, totals, and metadata), locked_by (integer, not null, foreign key referencing users.id), locked_at (text, not null).

---

### Discount & Coupon Tables

**discounts table** — predefined discount rules that cashiers can apply at billing time

Columns: id (primary key), name (text, not null — display name shown in billing UI), discount_type (text, not null — either FLAT or PERCENTAGE), value (integer, not null — stored times 100), min_order_amount (integer, not null, default 0 — the minimum order subtotal required to apply this discount), max_discount_cap (integer, nullable — for PERCENTAGE discounts, the maximum rupee amount that can be discounted even if the percentage would be higher), applies_to (text, not null, default ALL — one of ALL, DINE_IN, TAKEAWAY, or DELIVERY), is_active (integer, default 1), created_at.

**coupons table** — code-based discounts that customers can redeem by entering a code at billing

Columns: id (primary key), code (text, unique, not null — the coupon code string), discount_type (text, not null — either FLAT or PERCENTAGE), value (integer, not null — stored times 100), min_order_amount (integer, not null, default 0), max_discount_cap (integer, nullable), max_uses (integer, nullable — null means unlimited uses), times_used (integer, not null, default 0 — incremented atomically each time this coupon is successfully applied to a bill), valid_from (text, nullable — ISO datetime from which the coupon is active), valid_until (text, nullable — ISO datetime after which the coupon is no longer valid), is_active (integer, default 1), created_at.

---

### Customer Table

**customers table** — customer profiles for repeat customers and CRM tracking

Columns: id (primary key), name (text, not null), phone (text, unique, nullable — the primary lookup key when searching for a customer), email (text, unique, nullable), address (text, nullable), loyalty_points (integer, not null, default 0 — maintained for future loyalty module, display only in v1), total_spend (integer, not null, default 0 — cumulative total amount billed to this customer in paise, auto-updated on every receipt generation), visit_count (integer, not null, default 0 — number of completed orders linked to this customer, auto-updated), last_visit (text, nullable — timestamp of the most recent receipt linked to this customer), is_active (integer, default 1), created_at, updated_at.

---

### Notices Table

**notices table** — admin-created internal notices that appear on the Dashboard notice board

Columns: id (primary key), title (text, not null), body (text, not null — the full notice content), priority (text, not null, default NORMAL — one of LOW, NORMAL, HIGH, or URGENT), visible_to_roles (text, not null — a JSON array of role IDs stored as text, e.g. [1,2,3], controls which roles can see this notice), is_pinned (integer, default 0 — pinned notices always appear at the top of the notice board), created_by (integer, not null, foreign key referencing users.id), expires_at (text, nullable — if set, the notice is automatically hidden after this datetime), created_at.

---

### Audit Logs Table

**audit_logs table** — the immutable system-wide audit trail. Every meaningful action in the system creates an entry here. Entries are never updated or deleted.

Columns: id (primary key), user_id (integer, nullable, foreign key referencing users.id — null for system-triggered actions), action (text, not null — a descriptive action string such as MENU_ITEM_PRICE_CHANGED, RECEIPT_VOIDED, STAFF_DEACTIVATED, ROLE_PERMISSION_CHANGED, etc.), entity_type (text, not null — the type of entity that was affected such as item, variant, receipt, order, role, or staff), entity_id (integer, nullable — the ID of the specific entity that was affected), old_value (text, nullable — JSON representation of the entity's state before the change), new_value (text, nullable — JSON representation of the entity's state after the change), ip_address (text, nullable), device_id (text, nullable), created_at.

---

### Sync Events Table

**sync_events table** — stores all system events for the local sync server architecture and cloud sync queue. Every action that needs to be propagated to other devices or synced to the cloud is stored here.

Columns: id (primary key), event_id (text, unique, not null — a UUID generated at the time the event is created, used to prevent duplicate event processing), event_type (text, not null — one of ORDER_CREATED, ITEM_ADDED, KOT_SENT, ORDER_STATUS_CHANGED, ORDER_COMPLETED, RECEIPT_GENERATED, STOCK_DEDUCTED, WASTAGE_LOGGED, LOW_STOCK_ALERT, MENU_CHANGED, RECEIPT_VOIDED, or CONFLICT_DETECTED), payload (text, not null — the full event data serialized as JSON), device_id (text, not null — identifier of the device that generated this event), user_id (integer, nullable, foreign key referencing users.id), processed (integer, default 0 — set to 1 once the event has been acknowledged by the cloud), cloud_acked_at (text, nullable — timestamp when cloud acknowledgment was received), created_at.

---

## Database Indexes

After defining all tables, create the following indexes. These are critical for query performance and must not be skipped. Name each index exactly as listed.

- idx_orders_status on the orders table covering the columns status and created_at — optimizes queries that filter active orders by status
- idx_orders_table on the orders table covering the columns table_id and status — optimizes table occupancy checks
- idx_receipts_number on the receipts table covering the column receipt_number — optimizes the primary receipt lookup
- idx_receipts_created on the receipts table covering the columns created_at and branch_id — optimizes date range queries in analytics and receipts list
- idx_receipts_customer on the receipts table covering the column customer_id — optimizes customer history lookups
- idx_receipts_order on the receipts table covering the column order_id — optimizes order-to-receipt joins
- idx_order_items_order on the order_items table covering the column order_id — optimizes loading all items for an order
- idx_stock_ledger_ingredient on the stock_ledger table covering the columns ingredient_id and created_at — optimizes stock history queries
- idx_audit_entity on the audit_logs table covering the columns entity_type and entity_id — optimizes audit trail lookups for specific entities
- idx_audit_user on the audit_logs table covering the columns user_id and created_at — optimizes audit trail filtering by user
- idx_sync_events_processed on the sync_events table covering the columns processed and created_at — optimizes the pending cloud sync queue
- idx_users_username on the users table covering the column username — optimizes the login lookup query
- idx_order_items_variant on the order_items table covering the column variant_id — optimizes stock deduction lookups after billing
- idx_categories_sort on the categories table covering the columns is_active and sort_order — optimizes menu data delivery
- idx_items_category on the items table covering the columns category_id and is_active — optimizes item loading per category

---

## Migration System

Set up Drizzle's migration system so that the schema changes are applied to the SQLite database file on every app startup. The migration runner should be called inside the database initialization function that was created in Sprint 1.

The migration flow must be: on app startup, run all pending migrations in order. If the database is brand new, all migrations run from scratch. If the database already exists and is up to date, the migration runner detects this and does nothing. This ensures the database schema is always in sync with the code.

Generate the initial migration file from the schema definitions. This migration creates all tables and all indexes in the correct dependency order (parent tables before child tables that reference them via foreign keys).

---

## Seed Data

After migrations run successfully, check whether seed data needs to be inserted. Use a simple check: if the roles table has zero rows, run the seed. This prevents the seed from running twice.

### Seed the Four Default Roles

Insert exactly these four roles with is_default set to 1 for all of them (built-in roles cannot be deleted):
- Admin (or Owner)
- Cashier
- Waiter
- Kitchen Staff

### Seed the Full Permission Matrix for Each Role

For each role, insert rows into role_permissions for every permission flag it should have. Use the following complete permission matrix. For every permission listed under a role, insert a row with granted = 1. Permissions not listed for a role are simply not inserted (absence means no access).

**Admin role gets all permissions:**
ACCESS_DASHBOARD, ACCESS_ORDERS, ACCESS_MENU, ACCESS_STOCK, ACCESS_RECEIPTS, ACCESS_ANALYTICS, ACCESS_SETTINGS, CAN_CREATE_ORDER, CAN_EDIT_ORDER, CAN_CANCEL_ORDER, CAN_MARK_ORDER_COMPLETED, CAN_SEND_KOT, CAN_REOPEN_BILLED_ORDER, CAN_VOID_RECEIPT, CAN_PRINT_INVOICE, CAN_LOG_WASTAGE, CAN_ADD_STOCK, CAN_MANAGE_STAFF, CAN_MANAGE_ROLES, CAN_CONFIGURE_SETTINGS

**Cashier role gets these permissions:**
ACCESS_DASHBOARD, ACCESS_ORDERS, ACCESS_RECEIPTS, CAN_CREATE_ORDER, CAN_EDIT_ORDER, CAN_CANCEL_ORDER, CAN_MARK_ORDER_COMPLETED, CAN_SEND_KOT, CAN_PRINT_INVOICE

**Waiter role gets these permissions:**
ACCESS_DASHBOARD, ACCESS_ORDERS, CAN_CREATE_ORDER, CAN_EDIT_ORDER, CAN_MARK_ORDER_COMPLETED, CAN_SEND_KOT

**Kitchen Staff role gets these permissions:**
ACCESS_ORDERS

### Seed the Default Payment Modes

Insert three default payment modes: Cash (sort_order 1), Card (sort_order 2), and UPI (sort_order 3). All three should have is_active set to 1.

### Do Not Seed outlet_config

The outlet_config table starts empty. It will be populated during the first-time setup wizard built in Sprint 3. Do not insert any default row here.

---

## TypeScript Types

After the schema is defined, use Drizzle's type inference utilities to generate TypeScript types for every table. Export these types from the schema files or a dedicated types file. The types to export for each table are the Select type (the shape of a row read from the database) and the Insert type (the shape of data used to insert a new row). Name them clearly, for example UserSelect and UserInsert, RoleSelect and RoleInsert, OrderSelect and OrderInsert, and so on for every table.

These inferred types will be imported throughout the application in future sprints wherever database data is handled. Using Drizzle's inferred types ensures full type safety from the database layer all the way up to the API response and React components.

---

## Validation After This Sprint

After completing all of the above, verify the following:

Run the application. On startup, the migration runner should execute the initial migration and create all tables in the SQLite database file. Check that no migration errors occur.

Confirm that all tables exist in the database by inspecting the SQLite file. Every table listed in this prompt must be present.

Confirm that all indexes are created.

Confirm that the seed data is present: the roles table has exactly 4 rows, the role_permissions table has the correct number of rows matching the permission matrix above, and the payment_modes table has 3 rows.

Confirm that on a second startup, the migration runner detects that migrations have already run and does not re-run them.

Confirm that there are no TypeScript errors anywhere in the project.

Confirm that foreign key enforcement is active (PRAGMA foreign_keys = ON is being applied).

---

## Important Rules for This Sprint

Do not build any API routes, React components, or business logic in this sprint. This sprint is purely schema, migrations, indexes, seed data, and TypeScript types.

Every constraint described in this prompt (NOT NULL, UNIQUE, CHECK, foreign keys) must be implemented in the Drizzle schema definition. Do not rely on application-level validation alone for database constraints.

Do not modify any existing Sprint 1 files except the database initialization function (to add foreign key pragma and call the migration runner) and the existing database connection file (to add the Drizzle instance). Everything else from Sprint 1 stays untouched.

The monetary storage rule (multiply by 100, store as INTEGER) is absolute. There are no exceptions. Any column that represents a price, amount, total, charge, discount, or value in rupees must be stored as INTEGER in paise.
