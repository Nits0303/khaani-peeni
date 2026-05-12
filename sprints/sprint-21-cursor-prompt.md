# Sprint 21 — Infrastructure Module & Orders Module Visual Canvas Redesign
## Cursor-Ready Prompt

---

You are working on the khaani-peeni Restaurant POS desktop application. All V1 modules are complete. This sprint introduces Sprint 21: the Infrastructure module — a new first-class sidebar module — and a visual canvas redesign of the Orders module table view. This is a V2 feature. No existing V1 functionality must break. Billing, receipts, stock deduction, order lifecycle, audit logs, KOT flow, and all other V1 systems must continue to work exactly as before.

Read every section of this prompt completely before writing a single line of code. This is a complex, multi-part feature. Every decision has been pre-made and is described precisely below. Do not improvise on any layout, logic, or behavior that is specified here. If something is not mentioned, use your best judgment consistent with the existing dark theme and component patterns established in V1.

---

## Part 0 — Sidebar Contracted State: Global Rule for Orders and Infrastructure Modules

The contracted (icon-only) sidebar that was implemented for the Orders → Table POS view must now be the default and permanent state for the entire Orders module and the entire Infrastructure module. This means the sidebar is always in its contracted state whenever the user is anywhere inside the Orders module or the Infrastructure module — not just in the POS table view.

In the contracted state the sidebar is 64px wide, shows only icons with hover tooltips, and the main content area expands to fill the freed space. Provide a toggle button (a small chevron or hamburger icon) at the top of the contracted sidebar to let the user expand it back to full width if they choose. The expanded or contracted preference is stored in the Zustand UI store and persists while the user stays within these modules. When the user navigates to any other module (Dashboard, Receipts, Stock, etc.) the sidebar returns to its normal full-width state automatically.

This rule applies uniformly across every sub-view of these two modules: the Orders grid view, the Orders POS table view, the Infrastructure canvas view, and every modal or panel within them.

---

## Part 1 — New Sidebar Entry: Infrastructure Module

Add a new sidebar navigation item called "Infrastructure" positioned between the Orders item and the Receipts item in the sidebar. Use the LayoutGrid icon or Building2 icon from lucide-react as the sidebar icon. The Infrastructure module is accessible to all roles — every logged-in user can view it. However, the Edit Layout mode within the module is restricted to Admin and Manager roles only. There is no ACCESS_INFRASTRUCTURE permission needed for read access — any authenticated user who can log in can open this module.

---

## Part 2 — Database Schema Additions

Add the following new tables via a new Drizzle migration. Do not modify any existing V1 tables. All new tables follow the same conventions as V1: snake_case naming, INTEGER primary keys with AUTOINCREMENT, created_at and updated_at timestamps, monetary values stored as integers in paise.

### Table: floors
Columns: id (PK), name (TEXT NOT NULL), sort_order (INTEGER DEFAULT 0), is_active (INTEGER DEFAULT 1), created_at, updated_at.

### Table: sections
Columns: id (PK), floor_id (INTEGER FK → floors.id NOT NULL), name (TEXT NOT NULL), canvas_x (REAL NOT NULL — x position of the section boundary rectangle on the canvas), canvas_y (REAL NOT NULL), canvas_width (REAL NOT NULL), canvas_height (REAL NOT NULL), color (TEXT NULLABLE — optional tint color for the section boundary), sort_order (INTEGER DEFAULT 0), is_active (INTEGER DEFAULT 1), created_at, updated_at.

### Modify existing table: restaurant_tables
Add the following columns via migration with safe defaults: floor_id (INTEGER FK → floors.id NULLABLE), section_id (INTEGER FK → sections.id NULLABLE), canvas_x (REAL DEFAULT 100), canvas_y (REAL DEFAULT 100), shape (TEXT DEFAULT 'square' — one of square, circle, rectangle), canvas_width (REAL DEFAULT 120), canvas_height (REAL DEFAULT 120), seat_count (INTEGER DEFAULT 4). All existing rows get floor_id and section_id set to the default floor and section created during migration (see Part 3 V1 Migration below).

### Table: banquets
Columns: id (PK), floor_id (INTEGER FK → floors.id NOT NULL), section_id (INTEGER FK → sections.id NOT NULL), name (TEXT NOT NULL), canvas_x (REAL NOT NULL), canvas_y (REAL NOT NULL), canvas_width (REAL NOT NULL DEFAULT 280), canvas_height (REAL NOT NULL DEFAULT 200), status (TEXT DEFAULT 'available' — one of available, booked, active, completed), is_active (INTEGER DEFAULT 1), created_at, updated_at.

### Table: banquet_bookings
Columns: id (PK), banquet_id (INTEGER FK → banquets.id NOT NULL), customer_name (TEXT NOT NULL), customer_phone (TEXT NULLABLE), customer_email (TEXT NULLABLE), event_type (TEXT NOT NULL), guest_count (INTEGER NOT NULL), start_time (TEXT NOT NULL — ISO datetime), end_time (TEXT NOT NULL — ISO datetime), payment_method_id (INTEGER FK → payment_modes.id NULLABLE), advance_amount (INTEGER DEFAULT 0 — stored in paise), advance_paid (INTEGER DEFAULT 0 — boolean), notes (TEXT NULLABLE), status (TEXT DEFAULT 'upcoming' — one of upcoming, active, completed, cancelled), created_by (INTEGER FK → users.id NOT NULL), created_at, updated_at.

### Table: banquet_booking_staff
Columns: id (PK), booking_id (INTEGER FK → banquet_bookings.id NOT NULL), user_id (INTEGER FK → users.id NOT NULL). Unique constraint on (booking_id, user_id).

### Table: banquet_receipts
Columns: id (PK), booking_id (INTEGER FK → banquet_bookings.id NOT NULL), receipt_number (TEXT UNIQUE NOT NULL), amount (INTEGER NOT NULL — in paise), payment_method_id (INTEGER FK → payment_modes.id), payment_status (TEXT DEFAULT 'paid'), notes (TEXT NULLABLE), issued_by (INTEGER FK → users.id NOT NULL), issued_at (TEXT NOT NULL), created_at.

### Table: merged_tables
Columns: id (PK), anchor_table_id (INTEGER FK → restaurant_tables.id NOT NULL), order_id (INTEGER FK → orders.id NOT NULL), is_active (INTEGER DEFAULT 1), created_at.

### Table: merged_table_members
Columns: id (PK), merge_id (INTEGER FK → merged_tables.id NOT NULL), table_id (INTEGER FK → restaurant_tables.id NOT NULL). Unique constraint on (merge_id, table_id).

### Indexes to add
idx_sections_floor on sections(floor_id), idx_tables_floor_section on restaurant_tables(floor_id, section_id), idx_banquets_floor on banquets(floor_id, section_id), idx_bookings_banquet on banquet_bookings(banquet_id, status), idx_merged_tables_order on merged_tables(order_id).

---

## Part 3 — V1 to V2 Migration: Preserving Existing Data

During the Drizzle migration that adds the new columns, also run the following seed operations exactly once, gated by checking whether any floor rows exist:

Create one floor row: name = "Main Floor", sort_order = 0.

Create one section row inside that floor: name = "General", canvas_x = 50, canvas_y = 50, canvas_width = 900, canvas_height = 600.

Update all existing rows in restaurant_tables to set floor_id = the new Main Floor id and section_id = the new General section id, canvas_x = 100 + (row_index * 140), canvas_y = 100, shape = 'square', canvas_width = 120, canvas_height = 120, seat_count = 4. Distribute existing tables in a simple grid pattern (5 columns, auto row-wrap) within the General section so they are immediately visible and not stacked on top of each other.

This ensures zero data loss. All V1 tables are preserved and placed into the default floor and section automatically.

---

## Part 4 — Canvas Technology Choice

Use Konva.js with the react-konva bindings for all canvas rendering. Konva provides GPU-accelerated 2D canvas rendering, built-in drag-and-drop, hit detection, zoom and pan support, and is well-suited for interactive restaurant floor plan editors. Install konva and react-konva. All canvas elements (sections, tables, banquets, chair icons) must be rendered as Konva nodes. Do not use SVG or DOM-based drag libraries for the canvas. The Konva Stage is the root canvas element and must be sized to fill the available content area dynamically.

---

## Part 5 — Infrastructure Module: Full Specification

### 5.1 Page Layout

The Infrastructure module page uses the contracted sidebar (64px) as described in Part 0. The remaining content area is divided into two horizontal rows:

Top bar (56px tall): shows the module title "Infrastructure" in the yellow color, the Edit Layout toggle button on the right, and — when in edit mode — the Save Layout and Reset to Last Saved buttons.

Below the top bar: a floor tab bar (44px tall) showing all floors as horizontal tabs. The active floor is highlighted with the accent color (#E87C6C) background. An Add Floor button (plus icon) appears at the end of the floor tabs. Clicking a floor tab switches the canvas to that floor.

Below the floor tab bar: the Konva canvas fills all remaining vertical and horizontal space. This is where all sections, tables, and banquets are rendered.

### 5.2 Canvas Background and Appearance

The canvas background is a light neutral color: use #F2F0EE (a warm off-white) as the Konva Stage background fill. This is deliberately lighter than the app's dark theme to make the colored table cards and section boundaries pop visually. The canvas feels like a physical floor plan rendered on paper.

Implement zoom and pan on the canvas. Use Konva's built-in wheel event for zoom (ctrl+scroll or pinch) and middle-mouse-button drag or two-finger drag for panning. Show a zoom level indicator in the bottom right corner of the canvas (e.g. "85%"). Provide zoom-in (+) and zoom-out (-) icon buttons in the bottom right corner. Provide a "Reset View" button that snaps zoom back to 100% and centers the canvas. The canvas must be scrollable both horizontally and vertically beyond the visible viewport using Konva's Layer offset.

### 5.3 Section Rendering

Sections are drawn as rectangular bounded areas on the canvas. Each section is rendered as a Konva Rect with:

A very subtle fill: use a semi-transparent light color — rgba(0,0,0,0.04) — so the section boundary is visible but does not compete with table colors.

A dashed stroke border: 2px dashed in the color #AAAAAA (medium grey). This makes sections clearly visible without being distracting.

A section name label positioned at the top-left corner of the section boundary, inside the boundary. The label uses 12px font, the color #666666, and is not interactive (it is a visual label only). In edit mode the label becomes a double-clickable inline text editor for renaming the section.

Sections are not interactive in read-only mode — they are purely visual boundaries.

In edit mode, sections have resize handles at all four corners and four edge midpoints (standard 8-handle resize pattern). Dragging a handle resizes the section. The section cannot be resized smaller than the minimum size required to contain all its current tables and banquets. If a resize attempt would make the section smaller than its contents, block it and show a brief red flash on the section boundary.

A section can be renamed by double-clicking its name label in edit mode. Show an inline text input over the label. Press Enter or click outside to confirm.

A section can be deleted in edit mode only if it contains no tables or banquets. Show a small delete (trash) icon button at the top-right corner of the section boundary in edit mode. Clicking it shows the ConfirmationModal with the destructive Confirm button.

Creating a new section: in edit mode, an "Add Section" button appears in the top bar. Clicking it enters a "draw section" mode. While in draw mode, the cursor changes to a crosshair. The user clicks and drags on the canvas to draw the section boundary. On mouse release, if the drawn area meets the minimum size (at least 200x200px), the section is created and a name input prompt appears. The drawn area must not overlap with any existing section. If it overlaps, show a red translucent overlay on the conflicting area and prevent creation.

### 5.4 Table Rendering on Canvas

Each table is a Konva Group containing the shape, chair icons, and label text.

**Shape specifications:**

Square table: Konva Rect with equal width and height. Minimum 80x80px, maximum 160x160px. Corner radius 8px. Seat count: minimum 1, maximum 16 (4 per side). Default seat_count = 4, default size 120x120px.

Rectangle table: Konva Rect, width ≠ height. Minimum 100x80px, maximum 280x140px. Corner radius 8px. Seat count: minimum 2, maximum 20 (1 seat at each short end, up to 9 per long side). Default seat_count = 6, default size 200x100px.

Circle table: Konva Circle. Minimum radius 40px (80px diameter), maximum radius 80px (160px diameter). Seat count: minimum 2, maximum 20. Default seat_count = 4, default radius 55px.

**Chair icons around tables:**

Chair icons are small graphical representations placed around the table perimeter. Use a simple Konva Path or a small rounded rectangle with a small circle (head) to represent a chair — keep it minimal and consistent with the reference image style. Chair size: approximately 16x20px each.

For square tables: distribute chairs evenly on all four sides. Maximum 4 chairs per side, so a 4-seat table has 1 per side, an 8-seat table has 2 per side, a 16-seat table has 4 per side.

For rectangle tables: 1 chair at each short end (top and bottom center), remaining chairs distributed equally along the two long sides. A 6-seat table has 1 top, 1 bottom, 2 left, 2 right.

For circle tables: distribute chairs evenly around the circumference at equal angular intervals. A 4-seat circle has chairs at 0°, 90°, 180°, 270°.

Chair icon color must match the table status color scheme but at a darker shade to remain visible: for available status chairs use #5A9A7A (darker teal), for occupied status use #C05050 (darker red), for billing pending use #B07020 (darker amber). This matches the reference image style where chairs echo the table color.

**Table card interior:**

The table Rect or Circle fill color represents the current status using these pastel hex values consistent with the reference image style:

Available: #B2DFCF (soft teal-green)
Occupied / In Process: #F4B8B8 (soft pink-red)
Billing Pending (Completed status): #F9E0A0 (soft amber-yellow)
Merged: #C8D8F0 (soft blue)
Locked / Unavailable: #DCDCDC (soft grey)

Inside the table shape render two text lines centered vertically and horizontally:
Line 1: Table name, 12px bold, color #333333 (dark grey — readable on all pastel backgrounds).
Line 2: Status label (Available, Occupied, Billing, Merged), 10px regular, color #666666.

Do not show seat count or guest count as text inside the card. The chair icons communicate seat count visually.

**Table minimum clickable area:** Even at the smallest allowed size, the table shape must be large enough to be tapped by a finger on a touch screen — minimum 80x80px enforced hard in all resize logic.

### 5.5 Banquet Rendering on Canvas

Banquets are rendered as Konva Rect (rounded rectangle) groups, visually larger and more prominent than tables.

Minimum size: 240x160px. Default size: 280x200px. No maximum size enforced — the admin can make banquets as large as needed.

No chair icons around banquets. Instead, show a small "banquet" label tag at the top of the card in a contrasting color.

Banquet fill colors use darker versions of the table status colors:
Available: #4A9A7A (dark teal-green — approximately 30% darker than table available)
Booked: #9A6A3A (dark amber-brown)
Active: #C03030 (dark red)
Completed: #555555 (dark grey)

Inside the banquet card render three text lines:
Line 1: Banquet name, 14px bold, color #FFFFFF (white — readable on all dark backgrounds).
Line 2: Status label, 11px regular, color rgba(255,255,255,0.8).
Line 3 (only when Active): live countdown timer — "2h 14m remaining" in 11px. If over time, show "12m overdue" in a bright red: #FF4444.

When status is Available: show a small "Book" button rendered as a Konva Rect + Text inside the banquet card, positioned at the bottom center. Clicking this button opens the banquet booking form (see Part 7).

When status is Booked: show booking details summary inside the card (customer name, start time) and a "View Booking" label button.

When status is Active: show the live countdown and an "Open Order" label button.

When status is Completed: show "Completed" with the completion timestamp.

### 5.6 Edit Mode vs Read Mode

**Read mode (default):** No drag, resize, or creation is possible. All interactive elements on the canvas are navigation-only (clicking a table opens its order, clicking a banquet opens its booking or order). The canvas is still zoomable and pannable. The Edit Layout button is visible only to Admin and Manager roles.

**Edit mode:** Activated by toggling the "Edit Layout" button. Edit mode is only allowed when the system is online (internet connectivity required). If the system is offline, show a toast: "Layout editing requires an internet connection. Please reconnect to enable edit mode." and block the toggle.

Edit mode is also blocked if there are any active orders currently in the system. Active means any order with status PENDING, IN_PROCESS, or COMPLETED. Show a toast: "Layout editing is not available while there are active orders. Please complete or cancel all active orders first."

When edit mode is active, show a prominent yellow banner below the floor tab bar: "Edit Mode Active — Layout changes are not saved until you click Save Layout." Use the yellow color (#F0D080) as the banner background with dark text.

In edit mode:
- Tables and banquets can be dragged to new positions within their section. Dragging outside the section boundary is blocked — the element snaps back with a brief red flash.
- Tables cannot overlap other tables or banquets. Collision detection is enforced during drag. If a drop position would cause overlap, the element snaps back.
- Tables can be resized using drag handles at corners. Resize respects min/max size constraints for the shape.
- Right-clicking a table or banquet shows a context menu with: Rename, Change Shape (tables only), Change Seat Count (tables only), Delete.
- Banquets can be dragged and resized but cannot be changed to table shape.
- New tables can be added using an "Add Table" button in the edit mode toolbar. Clicking it adds a new default square table at the center of the currently visible canvas area inside the first available section. Auto-name it "Table [N+1]" where N is the current highest table number.
- New banquets can be added using an "Add Banquet" button. Same placement logic.
- Sections can be created, resized, renamed, and deleted as described in 5.3.

**Save Layout:** The Save Layout button commits all pending changes to the database by calling POST /api/infrastructure/save-layout. This endpoint receives the complete current state of all floors, sections, tables (positions, sizes, shapes, seat counts), and banquets on the canvas as a single payload and saves everything in one database transaction. On success, exit edit mode automatically, show success toast "Layout saved successfully", and emit an INFRASTRUCTURE_UPDATED Socket.io event to all connected devices.

**Reset to Last Saved:** Discards all unsaved changes and reloads the last persisted layout from the database. Show the ConfirmationModal first with title "Reset Layout", description "All unsaved changes will be discarded. The layout will return to the last saved state.", and the destructive Confirm button.

### 5.7 Floor Management

Add Floor: Clicking the plus button in the floor tab bar opens a small modal asking for the floor name. Required. Creates a new floor and automatically creates one default section named "General" inside it. The new floor tab appears immediately.

Rename Floor: Double-clicking a floor tab name in edit mode opens an inline text editor to rename it. Confirm on Enter or click outside.

Delete Floor: A small trash icon appears on the floor tab when in edit mode. Clicking it checks whether the floor has any sections, tables, or banquets. If any exist, show an info modal: "This floor cannot be deleted because it contains sections, tables, or banquets. Please remove all elements from this floor before deleting it." If the floor is empty, show the ConfirmationModal with the destructive button. On confirm, delete the floor. At least one floor must always exist — block deletion of the last remaining floor with a toast: "At least one floor must exist."

### 5.8 Table Context Menu (Edit Mode)

Right-clicking a table opens a small Konva-based or DOM-based context menu with the following actions:

Rename — opens an inline text editor over the table name.
Change Shape — a sub-menu showing Square, Rectangle, Circle. Changing shape recalculates seat count to the default for that shape and adjusts the canvas size to the default for that shape.
Change Seat Count — a small number input inline allowing adjustment within the allowed range for the current shape.
Delete — shows ConfirmationModal. A table can only be hard deleted if it has no associated orders in any status. If orders exist, soft-delete (is_active = 0) and show a toast: "Table disabled. It has historical orders and cannot be permanently deleted."

---

## Part 6 — Orders Module Visual Canvas Redesign

### 6.1 Orders Module: Replace Table Grid with Canvas

The Orders module currently shows the ALL sub-section as a flat grid of table cards. Replace this with a visual canvas that mirrors the Infrastructure module layout — the same Konva-based floor plan showing the same tables, banquets, and sections positioned exactly where the admin placed them in the Infrastructure module.

The Orders module canvas is always in read-only mode. Edit mode does not exist in the Orders module. The canvas is the same Konva Stage but without any edit controls, drag handles, resize handles, or context menus.

The Orders module still has its floor tabs at the top (below the contracted sidebar). Clicking a floor tab shows that floor's canvas. The canvas is zoomable and pannable using the same controls as the Infrastructure canvas.

The table and banquet cards render with the same visual style as the Infrastructure module but updated to reflect live order status in real time:

Available (no active order): teal-green fill (#B2DFCF).
Occupied (active order with PENDING or IN_PROCESS status): pink-red fill (#F4B8B8).
Billing Pending (active order with COMPLETED status): amber fill (#F9E0A0).
Merged group: blue fill (#C8D8F0) with a Konva Rect group boundary drawn around all member tables.

Clicking an available table: creates a new order for that table (same POST /api/orders flow as V1) and navigates to the POS-facing menu view.
Clicking an occupied table: opens the active order for that table (same flow as V1).
Clicking a table with multiple active orders: shows the order selection popup as described in Sprint 9.

### 6.2 Orders Module: Sub-Navigation Updates

The left sub-navigation panel that previously showed ALL, TAKEAWAY, DELIVERY, TABLES, HISTORY, KITCHEN now shows:

ALL — now renders the Konva canvas instead of the flat table grid. The canvas shows all floors (floor tabs visible). New Takeaway and New Delivery action cards appear as a small action bar above the canvas, not on the canvas itself — they are DOM elements positioned above the Konva Stage.

TAKEAWAY — unchanged from V1 (card list of active takeaway orders).
DELIVERY — unchanged from V1.
TABLES — removed as a separate sub-section. The TABLES view is now the ALL canvas view. The "TABLES" sub-nav item is replaced by the canvas in ALL.
HISTORY — unchanged from V1.
KITCHEN — unchanged from V1.

### 6.3 Real-Time Status Updates on Canvas

Set up Socket.io listeners in the Orders module canvas view for:
ORDER_CREATED — update the relevant table card fill color to occupied.
ORDER_STATUS_CHANGED — update the fill color based on the new status.
RECEIPT_GENERATED — update the table card back to available.
INFRASTRUCTURE_UPDATED — reload the canvas layout from the server.

The Konva canvas must update table colors reactively without a full re-render of the entire canvas. Update only the specific Konva nodes that changed by finding them by their table_id reference and updating their fill color via Konva's node.fill() and node.draw() methods.

---

## Part 7 — Banquet Booking System

### 7.1 Booking Form

When a user clicks the "Book" button on an available banquet card (in the Orders module canvas), open a large modal with the title "Book Banquet — [Banquet Name]". The modal uses the modal background color (#535053) and has a two-column layout for the form fields.

**Left column:**
Customer Name — TextInput, required.
Customer Phone — TextInput, optional. Supports existing customer lookup (same phone search pattern as Sprint 15 customer quick-add).
Customer Email — TextInput, optional.
Event Type — TextInput or SelectInput. Pre-filled options: Birthday, Anniversary, Corporate Event, Wedding Reception, Private Dinner, Other. Admin can type a custom value.
Number of Guests — NumberInput, required, minimum 1.
Notes — TextArea, optional.

**Right column:**
Start Date and Time — DateTime picker, required. Must be a future time.
End Date and Time — DateTime picker, required. Must be after start time. Minimum duration: 30 minutes.
Duration display — read-only calculated label showing "X hours Y minutes" between start and end times. Updates automatically as dates change.
Assigned Staff — a multi-select component showing all active Waiter role users. The user can select multiple waiters. At least one waiter must be assigned.
Payment Method — SelectInput showing all active payment modes.
Advance Amount — NumberInput with currency prefix. Stored in paise. Default 0.
Advance Paid toggle — ToggleSwitch. Default off. When on, the advance is marked as collected.

**Overlap validation:** When both start and end times are set, call POST /api/banquets/:id/check-availability with the start and end times. If any existing upcoming or active booking overlaps this time range for this banquet, show a red error message below the time fields: "This banquet is already booked from [existing start] to [existing end]. Please choose a different time slot." Disable the Create Booking button until the overlap is resolved.

**Create Booking button:** On submit, call POST /api/banquets/:id/bookings. On success:
- Update the banquet status to 'booked' in the database.
- Update the banquet card color on the canvas immediately.
- If advance_paid is true, automatically create a banquet_receipt record and generate a receipt number using the same daily-sequence format as V1 receipts (YYYY-MM-DD-XXXXX).
- Show success toast: "Banquet booked successfully."
- Close the modal.
- Emit a BANQUET_UPDATED Socket.io event to all clients.

### 7.2 Booking Detail View

When a user clicks "View Booking" on a booked banquet card, open a detail modal showing all booking information: customer details, event details, guest count, time slot, assigned staff names, advance payment status. Show a Cancel Booking button (red, destructive) and a Start Banquet button (accent color).

**Cancel Booking:** Only available if the booking status is 'upcoming' (start time has not yet been reached). Show ConfirmationModal. On confirm, set booking status to 'cancelled', set banquet status back to 'available', emit BANQUET_UPDATED event.

**Start Banquet:** Manually transitions the banquet to Active status. Updates banquet status to 'active', updates booking status to 'active'. Creates a new order linked to this banquet (using the same POST /api/orders logic with a new order_type of BANQUET). Navigates to the POS-facing menu view for the banquet order. Emits BANQUET_UPDATED event.

### 7.3 Active Banquet — Live Timer

When a banquet is active, the card shows a live countdown timer. Implement this as a server-calculated value: the server returns the end_time from the booking. The frontend calculates the remaining duration client-side by comparing the current local time to the end_time from the server. Update the displayed timer every second using a setInterval.

If current time has passed end_time, switch the display from "Xh Ym remaining" to "Xm overdue" in bright red (#FF4444). Show a pulsing red dot indicator on the banquet card to draw attention.

### 7.4 Banquet Order Behavior

**Before active (status is booked/upcoming):** An order can be created and items can be added to it, but KOT cannot be sent. The Send to Kitchen button in the Order Panel must be disabled with tooltip: "KOT can only be sent once the banquet is active."

**After active:** Full ordering and KOT functionality is enabled exactly as V1.

**One order per banquet:** When a banquet becomes active, one order is created and linked to it. If an order already exists (pre-created before activation), it becomes the active order. No second order can be created for the same banquet booking.

### 7.5 Banquet Advance Payment Receipt

When a booking is created with advance_paid = true, generate a banquet_receipt with:
- A receipt number using the V1 format: YYYY-MM-DD-XXXXX (using the same daily counter as regular receipts to maintain sequence).
- The advance_amount in paise.
- The payment_method_id.
- issued_by from the JWT.
- issued_at as the current timestamp.

This receipt is accessible from the Booking Detail View via a "View Advance Receipt" button. Clicking it opens the standard invoice print preview window from Sprint 12, adapted to show "ADVANCE PAYMENT — [Banquet Name]" as the order type banner instead of DINE-IN/TAKEAWAY/DELIVERY.

---

## Part 8 — Table Merge System

### 8.1 Merge Mode in Orders Module

Add a "Merge Tables" button to the Orders module top bar (visible only to users with CAN_EDIT_ORDER permission). This button appears above the canvas in the ALL sub-section.

Clicking "Merge Tables" activates Merge Mode. In Merge Mode a prominent yellow banner appears below the top bar: "Merge Mode Active — Select at least 2 available tables to merge." A Cancel Merge Mode button appears beside the banner.

In Merge Mode the behavior of the canvas changes: clicking an available table (no active order) toggles its selection. Selected tables show a blue highlight outline (3px solid #7EC8E3) and a checkmark icon overlay on the card. Clicking a selected table deselects it. Clicking an occupied table, a banquet, or a section does nothing — they are not selectable for merge.

A merge selection counter shows in the banner: "2 tables selected. Click Confirm Merge to proceed." The Confirm Merge button is enabled only when 2 or more tables are selected.

**Merge validation rules enforced before showing Confirm Merge:**
- All selected tables must be on the same floor. If tables from different floors are selected, show inline warning: "Tables from different floors cannot be merged. Please select tables from the same floor."
- Tables from different sections on the same floor CAN be merged — this is allowed.
- No selected table may have an active order. If a table with an active order is somehow selected (race condition), the Confirm Merge button shows an error.
- Banquets cannot be selected for merge.

### 8.2 Confirming a Merge

When Confirm Merge is clicked, show the ConfirmationModal with title "Merge Tables", description "These [N] tables will be merged into a single order. [First Table Name] will be the anchor table. All other tables will be linked to this order.", and the standard Confirm button.

On confirm:
1. Call POST /api/tables/merge with the array of selected table_ids. The first table in the selection array is the anchor.
2. Server creates a new order linked to the anchor table (POST /api/orders for the anchor table).
3. Server inserts a merged_tables row and merged_table_members rows for all selected tables.
4. Returns the new order_id and the merge_id.
5. Frontend exits Merge Mode.
6. On the canvas, draw a Konva Rect group boundary around all merged tables using a blue (#7EC8E3) dashed border. Display a combined label above the group: "Table A + Table B" in the blue color.
7. All merged tables show the Merged fill color (#C8D8F0) on their individual cards.
8. Clicking any table in the merged group opens the shared order.
9. Emit ORDER_CREATED and TABLES_MERGED Socket.io events to all clients.

### 8.3 Detaching a Table from a Merge

When viewing the order for a merged table group, show a "Detach Table" option in the order detail view. Clicking it shows a SelectInput of all non-anchor tables in the merge group. Selecting a table and confirming detaches it.

On detach:
1. Call POST /api/tables/detach with merge_id and table_id.
2. Server removes the table from merged_table_members.
3. If only the anchor table remains after detach, delete the merged_tables record (merge is dissolved — it is now a regular single-table order).
4. The detached table immediately becomes available (no order linked).
5. Update the canvas: remove the detached table from the group boundary. If the merge is dissolved, remove the group boundary and restore the anchor table to occupied (non-merged) appearance.
6. Emit TABLES_DETACHED Socket.io event.

---

## Part 9 — API Endpoints for This Sprint

### Infrastructure Endpoints

GET /api/infrastructure/layout — accessible to all authenticated users. Returns the complete layout: all floors with their sections, tables (with canvas positions, shapes, sizes, seat counts, and current order status), and banquets (with current booking/order status). This is the single endpoint that feeds both the Infrastructure canvas and the Orders canvas. Returns a deeply nested JSON: floors array → each floor has sections array and tables array and banquets array.

POST /api/infrastructure/save-layout — requires CAN_CONFIGURE_SETTINGS permission. Requires online mode (server checks connectivity). Accepts the full layout payload. In a single database transaction, updates all floor sort orders, all section positions and sizes, all table positions/sizes/shapes/seat counts, and all banquet positions. Creates audit log entry LAYOUT_SAVED. Emits INFRASTRUCTURE_UPDATED event. Returns success.

POST /api/infrastructure/floors — requires CAN_CONFIGURE_SETTINGS. Creates a new floor and a default "General" section inside it. Returns the new floor with its default section.

PUT /api/infrastructure/floors/:id — requires CAN_CONFIGURE_SETTINGS. Updates floor name. Creates audit log. Returns updated floor.

DELETE /api/infrastructure/floors/:id — requires CAN_CONFIGURE_SETTINGS. Validates floor has no sections/tables/banquets. Hard deletes if empty. Returns result.

POST /api/infrastructure/sections — requires CAN_CONFIGURE_SETTINGS. Creates a new section on a floor. Returns the section.

PUT /api/infrastructure/sections/:id — requires CAN_CONFIGURE_SETTINGS. Updates section name or canvas bounds. Returns updated section.

DELETE /api/infrastructure/sections/:id — requires CAN_CONFIGURE_SETTINGS. Validates section has no tables or banquets. Hard deletes if empty. Returns result.

### Banquet and Booking Endpoints

GET /api/banquets/:id/bookings — requires ACCESS_ORDERS. Returns all bookings for a banquet ordered by start_time.

POST /api/banquets/:id/check-availability — requires ACCESS_ORDERS. Accepts start_time and end_time. Checks for overlapping bookings. Returns { available: true } or { available: false, conflict: { start_time, end_time, customer_name } }.

POST /api/banquets/:id/bookings — requires CAN_CREATE_ORDER. Creates booking, optionally creates advance receipt. Updates banquet status to booked. Emits BANQUET_UPDATED. Returns the created booking.

PUT /api/banquets/:id/bookings/:booking_id/cancel — requires CAN_CANCEL_ORDER. Validates booking is not yet active. Updates statuses. Returns result.

PUT /api/banquets/:id/bookings/:booking_id/activate — requires CAN_MARK_ORDER_COMPLETED. Sets booking and banquet to active. Creates banquet order. Returns the order_id.

### Table Merge Endpoints

POST /api/tables/merge — requires CAN_EDIT_ORDER. Accepts table_ids array. Validates all rules (same floor, no active orders, no banquets). Creates order, merged_tables, merged_table_members. Emits ORDER_CREATED and TABLES_MERGED. Returns merge_id and order_id.

POST /api/tables/detach — requires CAN_EDIT_ORDER. Accepts merge_id and table_id. Removes from merge group. Returns updated merge state.

---

## Part 10 — Real-Time Events

Add the following new Socket.io event types to the sync_events table and emit them using emitToAll after every relevant server action:

INFRASTRUCTURE_UPDATED — emitted after save-layout. All devices reload the canvas.
BANQUET_UPDATED — emitted after any banquet status change. All devices update the banquet card.
TABLES_MERGED — emitted after a merge. All devices show the merged group highlight.
TABLES_DETACHED — emitted after a detach. All devices update the affected tables.

On the frontend, add Socket.io listeners for INFRASTRUCTURE_UPDATED and BANQUET_UPDATED in both the Infrastructure module and the Orders module canvas. On receiving INFRASTRUCTURE_UPDATED, reload the layout from GET /api/infrastructure/layout and re-render the canvas. On BANQUET_UPDATED, update only the affected banquet node.

---

## Part 11 — What Should Look Right After This Sprint

When a user opens the Infrastructure module they see the contracted sidebar (64px icons), the floor tabs (Main Floor by default), and the Konva canvas with the neutral off-white background. Sections are visible as dashed grey rectangles with their name labels. All existing V1 tables are placed inside the General section on Main Floor. Table cards show their shapes, chair icons matching seat count, and teal-green available fill color.

Switching to Edit Layout mode (Admin/Manager only, online only) shows the yellow edit banner and enables drag, resize, and context menu actions. The admin can drag tables within their section. Moving a table outside the section is blocked with a red flash. Resizing a table updates the chair icon count visually. Right-clicking opens the context menu. Adding a new table places it in the section.

Adding a new floor shows a prompt for the floor name. The new floor tab appears. A default General section is auto-created. The admin can draw new sections by clicking Add Section and dragging on the canvas.

Clicking Save Layout commits everything and exits edit mode with a success toast.

In the Orders module the ALL sub-section shows the Konva canvas floor plan instead of the flat card grid. Tables show their colors based on live order status. Clicking an available table creates an order and opens the POS view. Merging two tables shows the blue group boundary on both tables. The merged order opens from either table card.

Banquet cards are larger, darker-colored, and clearly distinct from tables. Clicking Book on an available banquet opens the booking form. The booking form validates time overlap, requires at least one staff assignment, and creates the booking with optional advance receipt.

When a banquet becomes active (via Start Banquet), the countdown timer shows on the card. The order opens and full KOT functionality is enabled. The timer updates every second. If overrun, the card shows the pulsing red overdue indicator.

---

## Part 12 — Rules and Constraints

Do not modify any V1 billing, receipt, stock, menu, or analytics code. All new code is additive only.

The Konva canvas must not cause React re-renders of the entire component tree on every frame. Use React refs to hold the Konva Stage and Layer references and update node properties imperatively for real-time status updates. Only use React state for high-level control (which floor is active, whether edit mode is on, etc.).

All canvas coordinates (canvas_x, canvas_y, canvas_width, canvas_height) are stored as device-independent logical pixels at a base zoom level of 1.0. The Konva Stage scale handles zoom transformations. Never multiply coordinates by the zoom factor before storing to the database.

The save-layout endpoint requires online mode. If the frontend detects offline mode (from the Zustand connectivity store), disable the Save Layout button and show a tooltip: "Saving layout requires an internet connection."

Table names auto-generated during creation follow the format "Table [N]" where N is the next available integer not already in use across all floors. This prevents name collisions when multiple floors exist.

The banquet booking time overlap check must use the outlet-configured timezone for all time comparisons, consistent with the rest of the application.

All new audit log entries for Infrastructure actions must use clearly descriptive action strings: FLOOR_CREATED, FLOOR_RENAMED, FLOOR_DELETED, SECTION_CREATED, SECTION_RENAMED, SECTION_DELETED, LAYOUT_SAVED, TABLE_ADDED, TABLE_RENAMED, TABLE_DELETED, BANQUET_ADDED, BANQUET_DELETED, BANQUET_BOOKED, BANQUET_ACTIVATED, BANQUET_BOOKING_CANCELLED, TABLES_MERGED, TABLE_DETACHED.
