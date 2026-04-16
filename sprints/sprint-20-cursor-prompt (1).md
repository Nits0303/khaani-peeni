# Sprint 20 — Dashboard Polish, Final Integration, Packaging & Production Build
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 20 — the final sprint. Sprints 1 through 19 are complete. Every module in the application has been built: Electron shell, database schema, auth system, first-time setup wizard, Restaurant Settings (all six sub-sections), Profile section, notification bell, Menu module, Orders module, Add to List modal, KOT flow, Receipts module, Stock module, Customers module, Discounts and Coupons management, Analytics module, Local Sync Server architecture, Notices system, Custom Fields, and the fully wired Dashboard.

In this final sprint your job is to do four things. First, complete a thorough integration pass across the entire application to fix any broken connections between modules, any missing error states, and any inconsistencies in the UI. Second, audit and polish the user experience — confirmation modals, toast messages, empty states, loading states, and visual consistency across all dark theme colors. Third, configure electron-builder for the production Windows build, create the app icon, and produce a working installable .exe. Fourth, run a final performance check on the most critical paths and ensure they meet the response time targets specified in the technical requirements.

This sprint is about making the application solid, consistent, and shippable. Do not add any new features. Do not modify the database schema. This sprint is purely integration, polish, and packaging.

Read this entire prompt carefully before writing anything.

---

## Part 1 — Cross-Module Integration Audit

Walk through every module-to-module integration point in the application and verify it works end to end. Fix any broken connections found. The following integration points must be tested and confirmed working:

### Orders → Receipts Integration

When a bill is generated from the Orders module billing screen, the receipt appears immediately in the Receipts module list without requiring a manual refresh. The RECEIPT_GENERATED Socket.io event must cause the Receipts list to add the new receipt to the top of the today filter. Verify this is working. If the Receipts module is not listening to RECEIPT_GENERATED, add the listener now.

When clicking "View Receipt" from the Orders module HISTORY tab detail view, the app must navigate to the Receipts module and automatically open the correct receipt detail view. Verify the receipt_id URL parameter is being read correctly by the Receipts module on mount and that the detail view opens. If this navigation was left as a stub, complete it now.

### Receipts → Orders Integration

When clicking the Order ID link inside a receipt detail view, the app must navigate to the Orders module HISTORY tab and highlight or open the corresponding order detail. Verify this works.

### Customers → Receipts Integration

When clicking a receipt number link in the Customer Order History section of the customer detail view, the app must navigate to the Receipts module and open the correct receipt detail. Verify the navigation parameter is being passed and received correctly.

### Analytics → Orders and Receipts Integration

Clicking the Sales Graph on the Dashboard must navigate to the Analytics module with the Sales Analytics tab pre-selected. Verify this navigation works and that the Analytics module respects the navigated tab selection.

### Billing → Customers Integration

When a bill is generated for an order that has a customer_id linked, the customer's total_spend, visit_count, and last_visit must be updated immediately. After billing, navigate to the Customers module and verify the specific customer's statistics reflect the new receipt.

### Menu → POS Data Cache Integration

After any menu change (editing a variant price, disabling an item, adding a modifier), verify that the next call to GET /api/menu/pos-data returns the updated data. Open the POS ordering screen immediately after a menu change and confirm the updated data is reflected. Verify the invalidatePosDataCache function is called by every menu mutation endpoint.

### Stock → Billing Integration

After generating a bill for an order with items that have recipe configurations, navigate to the Stock module and verify that the ingredient stock levels have been deducted correctly. Verify the stock_ledger shows the DEDUCTION entries with the correct reference_type = ORDER and reference_id = the order id.

### Notifications Integration

Verify every notification type defined in Sprint 6 is actually being triggered and appearing in the notification bell:
- Log a wastage entry and verify WASTAGE_LOGGED notification appears in the bell.
- Generate a receipt where an ingredient falls below threshold and verify LOW_STOCK_ALERT appears.
- Force a KOT failure by disconnecting the kitchen display and verify KOT_FAILURE notification appears after 5 retries.

### Settings → All Modules Integration

Verify that changing settings in Restaurant Settings correctly propagates to other modules:
- Change the outlet type from Dine-in to QSR in Business Configuration. Navigate to Orders module and verify the TABLES sub-section is hidden.
- Change back to Dine-in and verify TABLES reappears.
- Update the daily sales target and verify the Dashboard sales indicator color changes accordingly.
- Disable a payment mode in Billing Preferences and verify it no longer appears in the billing screen payment mode dropdown.

---

## Part 2 — Error State Audit

Every user-facing operation in the application must handle three states: loading, success, and error. Walk through the following categories and ensure error states are complete and consistent everywhere:

### API Error Handling

Every API call in the application must be wrapped in a try-catch block. When an API call fails due to a network error (the server is unreachable), show a toast notification: "Connection error. Please check your network and try again." in the red color. This must apply universally across every module.

When an API call returns an error response (4xx or 5xx), the error message from the response body (in the standard { success: false, error: { code, message } } format established in Sprint 3) must be shown to the user in a red toast. Never show raw error objects or JavaScript error messages to the user.

Create a centralized API error handler utility function that all API calls pass through. This function inspects the response, extracts the human-readable message, and shows the appropriate toast. This prevents each component from needing to implement its own error handling pattern. If this centralized handler does not exist yet, create it now and wire it into the existing API client layer.

### Form Validation Error States

Every form in the application must show clear inline validation errors when required fields are empty or when values fail validation. Walk through the following critical forms and verify inline validation is working:

First-time setup wizard steps 1, 2, and 3.
Login form.
Add Staff and Edit Staff modals.
Add Role modal with permission matrix.
Add Item, Add Variant, Add Modifier in Menu module.
Recipe Configuration modal (quantity must be greater than zero on save).
Add Ingredient modal in Stock module.
Wastage entry form (all fields required before submit).
Add Customer and Edit Customer modals.
Add Discount and Add Coupon modals.
Add Notice modal.

For every form that was not showing clear inline validation errors for empty required fields or invalid values, add the validation now. Use the red color for all validation error messages. Show errors below the relevant input field.

### Loading States

Every section that makes an API call must show a loading skeleton or loading indicator while the request is in progress. Walk through the following pages and verify loading states are present:

Dashboard on initial load (all sections should show skeletons).
Receipts list when changing date range or filters.
Analytics charts when filters change.
Order HISTORY tab when loading or filtering.
Customer detail view order history.
Stock ingredient list.
Menu module item list when switching categories.

Add skeleton loading states wherever they are missing.

### Empty States

Verify the following empty states are present and correctly styled:

Dashboard Notice Board when no notices exist.
Orders ALL sub-section when no tables and no active orders exist.
Orders HISTORY tab when no orders match filters.
Receipts list when no receipts match filters.
Stock Live Stock view when no ingredients exist.
Customers list when no customers exist.
Analytics charts when no data exists for the selected filters.
Menu module when no categories exist.
Menu right panel when a category has no items.

---

## Part 3 — UI Consistency Audit

Walk through the entire application and fix any visual inconsistencies against the defined dark theme. The following checks must be completed:

### Color Token Audit

Every background in the application must use one of the three background tokens: --bg-page (#302E30) for the main content area, --bg-card (#3C393C) for cards and panels, --bg-modal (#535053) for modals and overlays. No other background colors should be used. Check every page, modal, and overlay and fix any that are using incorrect background colors.

Every text element must use either --fg-white (#FFFFFF) for primary text, --fg-muted (#BBBBBB) for secondary text, or one of the semantic colors for contextual text (--fg-green for success, --fg-yellow for warning/sections, --fg-red for errors, --fg-blue for info, --accent #E87C6C for interactive elements and highlights).

Verify the accent color is consistently used for: all primary action buttons, active navigation items, active filter tabs, important numbers in KPI cards, and item prices in the POS view.

### Button Consistency

All primary action buttons (Create, Save, Add, Generate Bill, Send to Kitchen, etc.) use the accent color (#E87C6C) background with white text. All destructive action buttons (Delete, Void, Deactivate, etc.) in confirmation modals use the red color (#F07070) background. All secondary/cancel buttons use a neutral style with the card background color or transparent background with muted text. Verify this is consistent across every modal and form in the application.

### Badge Consistency

Order status badges must use consistent colors everywhere they appear (in Orders, Receipts, Analytics, HISTORY, customer order history, and anywhere else):

PENDING: muted grey background.
IN_PROCESS: orange background — use a custom orange color (#F09060) since it is not in the defined token set, or derive it from the existing yellow token.
COMPLETED: blue background using --fg-blue (#7EC8E3).
BILLED: green background using --fg-green (#7ED99F).
CANCELLED: red background using --fg-red (#F07070).

Receipt status badges:
LOCKED: muted grey.
REOPENED: amber using --fg-yellow (#F0D080).
VOID: red using --fg-red (#F07070).

Payment status badges:
PAID: green using --fg-green (#7ED99F).
NOT_PAID: red using --fg-red (#F07070).

Audit every location where these badges appear and ensure they are visually consistent.

### Typography Consistency

All section and sub-section headings use --fg-yellow (#F0D080). Page-level headings (the current page name in the top bar) use --fg-yellow. H1-equivalent large titles use --accent (#E87C6C). Primary body text uses --fg-white (#FFFFFF). Helper text and descriptions use --fg-muted (#BBBBBB). Timestamps and metadata use --fg-muted. Verify this across all pages.

### Spacing and Padding Consistency

All page content areas use consistent padding on all sides. All modal content uses consistent internal padding. All card content uses consistent internal padding. All table rows have consistent row height and cell padding. Walk through each page and fix any obvious spacing inconsistencies.

### Sidebar Active State Consistency

The sidebar navigation active item must consistently show the accent color left border (4px solid #E87C6C) and a slightly lighter background fill on the active route. All inactive items must use the muted text color for their icons and labels. Hover states must brighten consistently. Verify this is consistent across all 8 sidebar items and does not have any items that look different from the others.

---

## Part 4 — Confirmation Modal Audit

Every destructive or high-risk action in the application must go through the ConfirmationModal component built in Sprint 4. Walk through the following actions and verify each one has a confirmation modal with exactly two buttons (Cancel and Confirm) and no other dismiss mechanism:

Deleting a table, staff member, role, category, item, variant, modifier, ingredient, customer, discount, coupon, notice, payment mode, or additional charge.
Deactivating a staff member or customer.
Voiding a receipt.
Reopening a receipt.
Cancelling an order.
Marking an order complete.
Bulk availability toggle or bulk price update in the Menu module.
Any Settings changes gated by ChangeAwarenessModal.
Role permission updates.
Password reset for a staff member.
Clearing all filters in the Analytics module.
Discarding recipe changes when closing the Recipe Configuration modal without saving.
Any action labeled with the word "Delete", "Void", "Cancel", "Deactivate", "Remove", or "Clear" anywhere in the application.

For any of the above that are missing a confirmation modal, add one now using the existing ConfirmationModal component from Sprint 4. For destructive actions use the destructive prop on the Confirm button to show it in the red color.

---

## Part 5 — Performance Verification

Verify the following response time targets are met in a development build with a realistic amount of data in the database. Create seed data if needed to test with: at least 20 categories, 100 menu items with variants, 50 customers, 500 receipts, and 1000 stock ledger entries.

POS menu load (GET /api/menu/pos-data): must return in under 200ms. Since this endpoint uses an in-memory cache, the cached response should return in under 10ms. The uncached first build (after cache invalidation) must complete in under 200ms. If it is slower, optimize the query by ensuring only necessary joins are performed and all WHERE clauses use indexed columns.

Order item add (POST /api/orders/:id/items): must complete in under 300ms. This is a synchronous SQLite write. If slower, verify WAL mode and synchronous=NORMAL pragmas are applied.

KOT send (POST /api/orders/:id/kot): must complete in under 500ms end to end including the Socket.io event emission.

Bill generation (POST /api/orders/:id/bill): must complete in under 800ms for the transaction itself. Stock deduction runs asynchronously after the response is sent and is not included in this target.

Receipt list load (GET /api/receipts): must return in under 300ms with 500 receipts. Verify the idx_receipts_created index is being used.

Analytics computation (GET /api/analytics/overview): must return in under 2 seconds for a cold cache. For warm cache, must return in under 50ms.

Dashboard summary (GET /api/dashboard/summary): must return in under 300ms.

For any endpoint not meeting its target, add SQLite query logging in development mode to identify slow queries, then add the missing index, simplify the query, or add caching as appropriate.

---

## Part 6 — SQLite Optimization Final Pass

Verify the following SQLite optimizations are applied and active for the production build:

WAL journal mode must be enabled: verify PRAGMA journal_mode=WAL is applied on every database connection startup. Check by querying PRAGMA journal_mode and confirming the return value is "wal".

Synchronous mode must be NORMAL: verify PRAGMA synchronous=NORMAL is applied. The synchronous pragma should not be OFF (too risky) or FULL (too slow).

Foreign keys must be enabled: verify PRAGMA foreign_keys=ON is applied on every connection startup.

All indexes defined in Sprint 2 must exist in the production database. Query the SQLite master table to list all indexes and confirm every index from Sprint 2 is present.

Connection pooling: since better-sqlite3 is synchronous and single-connection, ensure the single connection is being shared across all route handlers rather than creating a new connection per request. Verify the database module exports a single connection instance that is imported everywhere.

---

## Part 7 — Electron Builder Configuration

Configure electron-builder for a production Windows build. This is the final packaging configuration that produces the installable .exe file.

### App Metadata

In the package.json and electron-builder configuration, set the following:

App name: khaani-peeni
App ID: com.khaanipeeni.pos
Product Name: Khaani Peeni POS
Version: 1.0.0
Description: Restaurant Point of Sale System
Author: Your Restaurant

### Icon Configuration

Create the app icon. The icon must be provided in multiple sizes for Windows:

A 256x256 pixel PNG as the base icon.
An ICO file containing multiple sizes (16x16, 32x32, 48x48, 64x64, 128x128, 256x256) for the Windows installer, taskbar, and desktop shortcut.

For the icon design, create a simple dark-themed icon using the khaani-peeni brand: a dark background (#302E30) with a stylized fork-and-spoon or bowl icon in the accent color (#E87C6C). The icon should be clean and recognizable at small sizes. Create this as an SVG first and then convert to PNG and ICO formats using sharp or a similar Node.js image processing library. If image generation is not available in the current environment, create a placeholder icon with a solid accent color background and the letter "K" in white text, and note that it should be replaced with a designed icon before commercial release.

### Build Configuration

Configure electron-builder with the following settings:

Output directory: dist-installer (separate from the Vite build output).

Windows NSIS installer configuration:
- One-click installer: false (shows the installation wizard so the user can choose the install location).
- Allow to change installation directory: true.
- Install mode: perMachine (installs for all users, requires admin elevation — appropriate for a POS system installed on a dedicated terminal).
- Create desktop shortcut: true.
- Create start menu shortcut: true.
- Shortcut name: Khaani Peeni POS.

File inclusion rules: include the compiled Electron main process files, the compiled Express server files, the compiled React renderer bundle (from the Vite build output), and node_modules. Exclude all source TypeScript files, test files, .git directory, and any development-only configuration.

ASAR packing: enable asar packaging for the application files. The SQLite database file and the uploads directory must be excluded from the ASAR and placed in the app data directory, not inside the ASAR. The ASAR exclusions list must include: the database file path pattern and the uploads directory.

### Build Scripts

Add the following scripts to package.json:

build:renderer — runs the Vite production build for the React renderer.
build:main — compiles the Electron main process TypeScript files.
build:server — compiles the Express server TypeScript files.
build — runs all three build steps in sequence.
package:win — runs the full build followed by electron-builder for Windows.
dist — alias for package:win.

### Build Verification

After configuring electron-builder, run a production build and verify:

The Vite build completes without errors and produces optimized JavaScript bundles with code splitting.

The TypeScript compilation for main and server completes without type errors.

Electron-builder produces a dist-installer directory containing the NSIS installer .exe file.

The installer can be executed and installs the application without errors.

The installed application launches correctly, shows the first-time setup wizard on first launch, and all modules work correctly in the installed build.

The SQLite database file is created in the correct Electron userData directory on the installed machine (not inside Program Files or the ASAR).

The LAN access works from a browser after installation: navigating to http://[IP]:3000 loads the React application correctly.

---

## Part 8 — Final Application Audit Checklist

Run through the following final checks before marking the project complete:

### TypeScript

Run tsc --noEmit across the entire project. There must be zero TypeScript errors. Fix every error found. Do not use any type assertions (as any) as a workaround — fix the actual type issue.

### Console Errors and Warnings

Open the Electron app and open the DevTools console. There must be zero console errors on initial load. Navigate through every page and check that no console errors appear during normal use. Common sources of console errors to fix: missing dependencies in React useEffect arrays, invalid prop types, key prop warnings in React lists, unhandled Promise rejections, and failed resource loads.

### Navigation and Routing

Test every navigation link and route in the application:

- All 8 sidebar navigation items load their respective pages correctly.
- The back button in the POS-facing menu view returns to Orders correctly.
- The back button in the billing screen returns to the order correctly.
- Receipt links in HISTORY tab open the correct receipt in Receipts module.
- Order links in Receipts module open the correct order in Orders HISTORY.
- Receipt links in Customer detail view open the correct receipt.
- Clicking the Sales Graph on Dashboard navigates to Analytics.
- Clicking a table card on Dashboard navigates to that table's order in Orders.
- The login redirect after session expiry works correctly.
- The logout button clears state and returns to login.
- Navigating to a protected route without authentication redirects to login.
- Navigating to a route without sufficient permissions shows the Access Denied screen.

### Data Integrity Checks

Verify the following data integrity rules are working:

- A receipt can only be generated once per order. If POST /api/orders/:id/bill is somehow called twice, the second call must fail due to the UNIQUE constraint on receipts.order_id.
- price_snapshot values on order_items are never null and always reflect the price at the time of adding, not the current menu price.
- VOID receipts never appear in Total Sales calculations. Check the Analytics module, Dashboard, and billing history against a voided receipt to confirm it is excluded.
- Deactivated staff members cannot log in. Test by attempting login with a deactivated account.
- Deleted items (soft-disabled) do not appear in the POS ordering screen even if they have active variants.

### Mobile Browser Basic Compatibility

Since LAN devices (tablets) access the app via browser, do a basic check of the application layout at tablet-typical screen sizes (1024x768 and 768x1024). The application should be functional (not necessarily pixel-perfect) at these sizes. Fix any layout breakages that would make the application unusable on a tablet in landscape mode. The most critical screens to check are: the Orders module (table grid must be scrollable), the POS-facing menu view (must be usable), the Add to List modal (must be scrollable), and the billing screen (all controls must be accessible).

---

## Part 9 — Deferred Feature Stubs Verification

Verify that all features deferred to future versions are properly stubbed with the correct disabled state and tooltips, not silently absent. The following must be present in the application as visible-but-disabled elements:

Export button in Analytics module — visible but disabled with tooltip "Export coming in a future version."

Export button in Receipts module — visible but disabled with tooltip "Export coming in a future version."

Loyalty Points redemption in Customers module — the Loyalty Points column must be visible in the customer table and detail view, but no redemption UI exists. The column header should have a tooltip "Loyalty redemption coming in a future version."

Time-based menu availability — not in v1, no UI stub needed.

Multi-Branch Integration — not in v1. No UI for it but the branch_id column exists in the database on orders and receipts.

Weekly grouping in Analytics for date ranges over 7 days — deferred. The current implementation groups by day for all ranges. Add a disabled "Weekly view" toggle in the Analytics Sales tab that shows a tooltip "Weekly grouping coming in a future version."

---

## What the App Should Look Like After This Sprint

khaani-peeni is a complete, polished, and installable Restaurant POS application.

Every module is connected to every other module where the integration exists. Navigating between modules via links and deep navigation works correctly everywhere. Real-time updates propagate across all open modules simultaneously.

The visual design is consistent throughout the application. All backgrounds use the correct dark theme tokens. All text uses the correct color tokens. All status badges use consistent colors everywhere they appear. All buttons follow the established pattern (accent for primary, red for destructive, neutral for cancel).

Every form validates properly before submission. Every API error is shown to the user in a readable toast notification. Every loading state shows a skeleton. Every empty state shows a meaningful message.

The electron-builder configuration produces a working Windows NSIS installer. Installing it produces a working desktop application that persists data correctly in the Electron userData directory. The LAN access works from a browser after installation.

Running tsc --noEmit produces zero errors. Opening the DevTools console and navigating through the entire application produces zero console errors.

The application is ready for use in a real restaurant environment.

---

## Important Rules for This Sprint

Do not add any new features, new database tables, new API endpoints, or new UI screens in this sprint. Every change must be a fix, a polish, a completion of an existing stub, or a packaging configuration. If you identify something that requires a new feature to fix properly, document it as a known limitation and move on.

Every TypeScript error must be fixed. Do not use type assertions (as any) to bypass type checking. If you encounter a type error that is genuinely difficult to fix, consult the existing type definitions from Sprint 2 and use the correct Drizzle-inferred types.

The electron-builder configuration must produce a working installer on the first attempt. Test the installer in the development environment before considering the sprint complete.

Performance targets from Part 5 are requirements, not suggestions. If an endpoint is not meeting its target, do not complete the sprint until it is fixed. Use the idx_ indexes from Sprint 2 and the in-memory caches from Sprints 8 and 17 to achieve the targets.

The deferred features in Part 9 must be visible as disabled stubs. A completely absent feature creates confusion — the user does not know if the feature was intentionally omitted or is a bug. Disabled stubs with tooltips communicate intent clearly.
