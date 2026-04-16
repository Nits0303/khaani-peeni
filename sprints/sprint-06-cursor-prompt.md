# Sprint 6 — Profile Section & Notification Bell
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 6. Sprints 1 through 5 are complete — the Electron shell, full database schema, auth system, login screens, and the complete Restaurant Settings page are all working.

In this sprint your job is to build two features that are persistent across the entire application: the Profile section at the bottom of the sidebar and the notification bell in the top bar. Both of these were built as placeholder shells in Sprint 1. This sprint replaces those placeholders with fully functional, real-data-driven components.

The Profile section is the identity layer — it shows who the restaurant is and who is logged in, and gives the logged-in user access to their account management actions. The notification bell is the real-time alert system — it receives and displays in-app notifications pushed via Socket.io for stock alerts, KOT failures, system conflicts, and other important events.

After this sprint, every logged-in user will see their real name and role in the sidebar, the Admin can edit the restaurant's profile and change their password, and all users will receive real-time in-app notifications for relevant system events.

Read this entire prompt carefully before writing anything.

---

## Profile Section — Sidebar Bottom Panel

The Profile section is always visible at the very bottom of the sidebar regardless of which page is active. It must never be hidden, collapsed, or navigated away from. It is a persistent panel separated from the navigation items above it by a subtle horizontal divider.

### Visual Layout of the Panel

The panel shows the following elements stacked vertically in compact form:

At the top of the panel, show the restaurant logo and name. If a logo_path is saved in outlet_config, display the logo image as a small rounded square thumbnail (approximately 32 by 32 pixels). If no logo is saved, show a placeholder icon using a fork-and-knife or similar food icon from lucide-react in the accent color. Next to the logo, show the restaurant's shop_name from outlet_config in white primary text, bold. Below the shop name, show the restaurant's phone number in muted text if it is configured, otherwise show the city/address in muted text if available, otherwise show nothing.

Below the restaurant identity row, show a divider line.

Below the divider, show the logged-in user's information. Show a circular avatar with the first letter of the user's name in uppercase, using the accent color as the background and white text. The avatar should be approximately 32 by 32 pixels. Next to the avatar, show the user's full name in white primary text and their role name as a small badge below the name. Use the accent color badge for Admin, blue for Cashier, green for Waiter, yellow for Kitchen Staff, and muted color for custom roles.

At the bottom of the panel, show two icon buttons side by side. On the left, a settings/edit icon button that opens the Profile management modal. On the right, a logout icon button (use the LogOut icon from lucide-react). These buttons use the muted text color and brighten to white on hover.

### Profile Management Modal

When the edit icon button is clicked, open the Profile management modal. This modal uses the modal background color and has two tabs at the top: Basic Details and Account Details.

This modal is accessible to all logged-in users, not just Admin. However, the fields available differ based on role as described below.

#### Basic Details Tab

This tab shows the restaurant's identity information. It is only editable by Admin. For all other roles, the fields are read-only and display the current values.

The fields shown are:

Restaurant Name — TextInput pre-filled with shop_name from outlet_config. Required for Admin.

Address — TextInput pre-filled with address from outlet_config. Optional.

Contact Number — TextInput pre-filled with phone from outlet_config. Optional. Validate that if entered, it is a valid phone number (at least 7 digits, numeric with optional + prefix and spaces).

Email — TextInput pre-filled with email from outlet_config. Optional. Validate email format if entered.

Restaurant Logo — a logo upload section. Show the current logo as a preview if one exists (load from logo_path). Show an Upload Logo button that opens the OS file picker filtered to image files (jpg, jpeg, png, webp). When an image is selected, show a preview of the selected image before saving. The uploaded file should be saved to the Electron app's userData directory in a subfolder named uploads. Store the file path in outlet_config logo_path. Show a Remove Logo button if a logo is currently set, which clears the logo_path.

For non-Admin users, show all fields as read-only text (not input fields) and hide the Save Changes button. Show a note in muted text: "Contact your Admin to update restaurant details."

For Admin, show a Save Changes button at the bottom. When clicked, call PUT /api/settings/outlet with the updated fields. On success, update the restaurant name and logo in the sidebar Profile panel immediately (reactively from the Zustand settings cache). Show a success toast: "Restaurant details updated successfully."

**Data Propagation Rule — Critical:** Profile changes to the restaurant name, address, phone, or email must update the outlet_config table and the Zustand settings cache. They must never retroactively change any existing receipts. Existing receipts store snapshots of the restaurant identity at the time of billing and those snapshots are immutable. This rule is enforced by the billing system in a later sprint but must be documented in a code comment wherever outlet_config is updated to make this intent explicit.

#### Account Details Tab

This tab is available to all logged-in users and shows account management for the currently logged-in user only.

Show the following read-only information at the top: the user's full name, their username (in muted text), and their role badge.

Below the read-only info, show a Change Password section with the heading "Change Password" in the yellow color.

The Change Password form has three fields:

Current Password — password TextInput with show/hide toggle. Required.

New Password — password TextInput with show/hide toggle. Required. Same strength requirements as before: minimum 8 characters, at least one uppercase letter, one lowercase letter, and one number. Show the password strength indicator.

Confirm New Password — password TextInput with show/hide toggle. Required. Must match New Password exactly. Show a real-time match indicator.

A Change Password button using the accent color. Disabled until all three fields are valid and New Password matches Confirm New Password.

When clicked, call POST /api/auth/change-password with the three field values. This endpoint was built in Sprint 3. On success, clear all three fields, show a success toast: "Password changed successfully. You will be logged out of all other devices.", close the modal, and do not log out the current session (the user stays logged in on the current device but all other sessions are invalidated). On failure with "Current password is incorrect" error, show that message in red below the Current Password field.

### Logout Button Behavior

The logout icon button in the sidebar Profile panel must work as follows:

No confirmation modal is required for logout. It is a single-click action.

Call POST /api/auth/logout to invalidate the session server-side.

Clear the JWT from localStorage.

Clear the Zustand auth store (token, user profile, permissions).

Navigate immediately to the login screen.

Do not show any loading state for logout — it should feel instant. If the API call fails for any reason (network error), still clear the local state and navigate to login. The session will expire naturally on the server side.

### Wiring the Profile Panel to Real Data

Replace the placeholder Profile panel from Sprint 1 with the real implementation. The panel must reactively update when:

The restaurant name changes (after saving Basic Details). Read from the Zustand settings cache.

The user's name changes (after a staff edit by Admin). Read from the Zustand auth store user profile.

The restaurant logo changes (after uploading or removing). Read from the Zustand settings cache.

---

## Notification Bell — Top Bar

The notification bell was built as a placeholder in Sprint 1. This sprint replaces it with a fully functional real-time notification system.

### Bell Icon and Badge

The bell icon (Bell from lucide-react) sits in the top bar on the right side. When there are unread notifications, show a badge on the bell. The badge uses the accent color background with white text showing the unread count. If the count is 10 or more, show "9+" instead of the actual number. If there are no unread notifications, hide the badge entirely (do not show a zero).

### Notification Dropdown Panel

Clicking the bell icon toggles a dropdown panel that appears below the bell, aligned to the right edge of the bell button. The panel should be approximately 380 pixels wide and a maximum of 480 pixels tall with overflow scrolling. It floats above all page content using a high z-index. Clicking anywhere outside the panel closes it.

The panel has a header row showing the text "Notifications" in white bold text and a "Mark all as read" button in the accent color text style on the right. If there are no unread notifications, the "Mark all as read" button is hidden.

Below the header, the panel shows the list of notifications. Each notification item occupies a row in the panel with:

An icon on the left indicating the notification type. Use different lucide-react icons for different types: AlertTriangle (amber/yellow) for low stock alerts, Trash2 (muted) for wastage logs, XCircle (red) for KOT failures, AlertOctagon (red) for stock inconsistencies, GitMerge (blue) for sync conflicts, Info (blue) for general info notifications.

The notification message text in white primary color. Keep messages concise and action-oriented.

A relative timestamp below the message in muted text: "Just now", "2 mins ago", "1 hour ago", "Yesterday", etc. Calculate these relative times from the notification's created_at timestamp.

An unread indicator — a small filled circle using the accent color on the right side of the row for unread notifications. This disappears when the notification is marked as read.

The row background uses the card background color. On hover, brighten slightly. Unread notifications have a very subtle left border in the accent color to distinguish them visually.

Clicking a notification row marks it as read and, where applicable, navigates to the relevant module. For example, clicking a low stock alert navigates to the Stock module. Clicking a KOT failure navigates to the Orders module. Clicking a sync conflict navigates to Restaurant Settings.

At the bottom of the panel, if there are more than 10 notifications, show a "View all" link in the accent color text style that expands the panel or loads more entries.

If there are no notifications at all, show a centered empty state inside the panel: a bell icon in muted color with the text "No notifications yet" in muted text.

### Notification Types and Their Messages

Define the following notification types. Each type has a message template that is populated with real data when the notification is created.

**LOW_STOCK_ALERT** — triggered when an ingredient's current_stock falls below its low_stock_threshold after a stock deduction. Message: "[Ingredient Name] is running low — [current stock] [unit] remaining." Navigation target: Stock module.

**WASTAGE_LOGGED** — triggered when any user logs a wastage entry. Message: "[User Name] logged wastage: [quantity] [unit] of [Ingredient Name] ([reason])." Navigation target: Stock module.

**STOCK_INCONSISTENCY** — triggered when a receipt reopen causes a stock reversal that results in negative stock for any ingredient. Message: "Stock inconsistency detected for [Ingredient Name]. Current stock is negative after receipt edit. Manual review required." Navigation target: Stock module.

**KOT_FAILURE** — triggered when a KOT cannot be delivered to the kitchen after all retry attempts are exhausted. Message: "KOT could not be delivered for [Order Type] Order #[Order ID] — Table [Table Name / Reference]. Please check kitchen display connectivity." Navigation target: Orders module.

**CANCELLATION_STOCK_REVERSAL** — triggered when an order cancellation causes stock to be reversed after it had already been deducted. Message: "Stock reversed for [Ingredient Name] — [quantity] [unit] restored due to order cancellation." Navigation target: Stock module.

**SYNC_CONFLICT** — triggered when the local sync server detects a conflict between two devices. Message: "Sync conflict detected for [entity type] #[entity id] between [device 1] and [device 2]. Admin resolution required." Navigation target: Restaurant Settings.

**GENERAL** — a catch-all type for system messages that do not fit other categories.

### Notification Visibility Rules

Not all notifications are visible to all users. Apply the following rules:

LOW_STOCK_ALERT — visible to Admin only.
WASTAGE_LOGGED — visible to Admin only.
STOCK_INCONSISTENCY — visible to Admin only.
KOT_FAILURE — visible to all users with CAN_SEND_KOT permission (Admin, Cashier, Waiter).
CANCELLATION_STOCK_REVERSAL — visible to Admin only.
SYNC_CONFLICT — visible to Admin only.

When a notification is pushed via Socket.io, the frontend must check the current user's permissions before adding it to the notification store. Notifications that the current user is not supposed to see must be silently discarded on the client side even if the Socket.io event arrives.

### Notification State Management

Create a dedicated notifications Zustand store (this replaces the empty placeholder from Sprint 1). The store holds:

An array of notification objects. Each notification object has: a unique id (UUID), the notification type, the message string, the navigation target route, a created_at timestamp, and a boolean is_read flag.

A computed unread count derived from the array.

Actions: addNotification (adds a new notification to the front of the array), markAsRead (sets is_read to true for a specific notification id), markAllAsRead (sets is_read to true for all notifications), and clearAll (empties the array).

The notification array is stored in memory only — do not persist notifications to localStorage or the database. Notifications are session-scoped. When the user logs out and logs back in, the notification list starts fresh.

Cap the notification array at a maximum of 50 entries. When a new notification arrives and the array already has 50 entries, remove the oldest entry before adding the new one.

### Socket.io Event Handling for Notifications

On the frontend, set up Socket.io event listeners for the following events. When each event arrives, create a notification object and call addNotification on the store, but only after checking visibility rules.

Listen for LOW_STOCK_ALERT events (emitted by the stock deduction logic, to be fully wired in Sprint 14). When received, create a LOW_STOCK_ALERT notification with the ingredient name, current stock, unit, and threshold from the event payload.

Listen for WASTAGE_LOGGED events (to be fully wired in Sprint 14). Create a WASTAGE_LOGGED notification.

Listen for KOT_SENT events with a failed delivery status (to be fully wired in Sprint 10). Create a KOT_FAILURE notification.

Listen for CONFLICT_DETECTED events (to be fully wired in Sprint 18). Create a SYNC_CONFLICT notification.

For this sprint, wire up the Socket.io listeners and the notification store correctly. The actual event emitters for most of these will be added in their respective sprints. What matters in this sprint is that the notification infrastructure is complete and ready to receive events. Test the notification UI by creating a test utility function (development only, not accessible in production) that can push a fake notification of any type into the store directly.

### Socket.io Client Setup

The Socket.io client should already be initialized from Sprint 1's shell. If it is only a stub, complete the initialization now. The Socket.io client must:

Connect to the embedded Express server at the same origin (using the current host and port 3000).

Automatically reconnect if the connection drops, with exponential backoff.

On successful connection, emit an AUTHENTICATE event with the current JWT token so the server can associate this socket connection with the logged-in user. This allows the server to emit events targeted at specific users or roles in future sprints.

On the server side, handle the AUTHENTICATE event in the Socket.io connection handler. When received, store the socket id and user id association in a Map in memory. This allows the server to emit events to a specific user's socket(s) by looking up their socket ids. When a socket disconnects, remove it from the Map.

Create a server-side utility function called emitToUser(userId, eventName, payload) that looks up all socket ids for a given user id and emits the event to each of them. Create a similar function called emitToRole(roleId, eventName, payload) that looks up all connected users with a given role and emits to their sockets. Create a third function called emitToAll(eventName, payload) that broadcasts to all connected clients. These three functions will be called by API route handlers in all future sprints to push real-time events.

---

## API Endpoints for This Sprint

**GET /api/profile** — requires authentication (any role). Returns the outlet_config fields needed for the Basic Details tab (shop_name, address, phone, email, logo_path) and the current user's profile (name, username, role name). This is a combined endpoint to load all Profile modal data in a single request.

**PUT /api/profile/restaurant** — requires Admin role (CAN_CONFIGURE_SETTINGS permission). Accepts shop_name, address, phone, email. Updates the corresponding fields in outlet_config. Creates audit log entry. Updates the Zustand settings cache on the frontend after success. Returns the updated fields.

**POST /api/profile/logo** — requires CAN_CONFIGURE_SETTINGS permission. Accepts a multipart form upload. Saves the image file to the Electron userData uploads directory. Updates logo_path in outlet_config. Returns the new logo_path. On the frontend, after success, update the settings cache logo_path and refresh the sidebar profile panel logo display.

**DELETE /api/profile/logo** — requires CAN_CONFIGURE_SETTINGS permission. Clears the logo_path in outlet_config. Optionally deletes the file from disk. Returns success.

The change-password endpoint was built in Sprint 3 and does not need to be rebuilt. Just wire the Account Details tab to call the existing POST /api/auth/change-password endpoint.

---

## Updating the Zustand Settings Cache

After a successful PUT /api/profile/restaurant call, update the Zustand settings cache with the new shop_name, address, phone, and email values. The sidebar Profile panel reactively reads shop_name from this cache, so it will update immediately without requiring a page reload or re-fetch.

After a successful POST /api/profile/logo or DELETE /api/profile/logo call, update the logo_path in the Zustand settings cache. The sidebar Profile panel reactively reads logo_path, so the logo display updates immediately.

---

## What the App Should Look Like After This Sprint

The sidebar Profile panel shows real data: the restaurant's name (from outlet_config), the logo if one is set, and the logged-in user's name and role badge. Clicking the edit icon opens the Profile modal.

In the Profile modal's Basic Details tab, the Admin can view and edit the restaurant name, address, contact, email, and logo. Non-Admin users see the same information in read-only form.

In the Profile modal's Account Details tab, any logged-in user can change their password. The change-password flow works correctly, invalidates other sessions, and the current session stays active.

The logout button immediately logs out the user and navigates to the login screen.

The notification bell shows a badge when there are unread notifications. Clicking it opens the dropdown panel. The dropdown shows the empty state when no notifications exist. Using the development test utility, creating fake notifications of different types shows them correctly in the panel with the right icons, messages, and timestamps. Clicking a notification marks it as read and the unread indicator disappears. Mark all as read clears all indicators and hides the badge.

The Socket.io client connects successfully on app load, emits the AUTHENTICATE event with the JWT, and the server stores the user-socket association.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The Profile section edit modal is accessible to all logged-in users but editing is restricted to Admin for the Basic Details tab. Enforce this both in the UI (hide Save button for non-Admin) and implicitly through the API permission check on PUT /api/profile/restaurant.

Notifications are session-scoped and in-memory only. Do not persist them to the database or localStorage. The notification store starts fresh on every login.

The Socket.io server-side user-socket Map must be cleaned up correctly when sockets disconnect to prevent memory leaks. Every disconnect event must remove the socket from the Map.

The emitToUser, emitToRole, and emitToAll utility functions must be exported from a single server-side file and imported by all route handlers in future sprints. Do not duplicate socket emission logic across route files.

The logo file upload must save to the Electron userData directory, not the application installation directory. The application directory may be read-only on some Windows installations. Always use app.getPath('userData') for user-generated files.

Do not modify any Sprint 1 through 5 functionality except to replace the Profile panel placeholder and notification bell placeholder from Sprint 1 with the real implementations built in this sprint.
