# Notification Preferences — Restaurant Settings

## Background

The app currently fires notifications for a wide range of events — low stock alerts, leave requests, warnings, reservation updates, receipt voids, food ready signals, and more. Right now there is no way for the admin to control which roles receive which notifications. Everything fires for everyone who has access, which leads to notification overload and a cluttered notification bell. This feature adds a dedicated Notification Preferences section in Restaurant Settings where the admin can configure exactly what each role sees.

---

## Database Schema

### New table: `notification_preferences`

This table stores the on/off preference for each notification type per role per branch. Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` as TEXT NOT NULL referencing branches.id, `role_id` as INTEGER NOT NULL referencing roles.id, `notification_type` as TEXT NOT NULL (the event key, e.g. `LOW_STOCK_ALERT`, `LEAVE_REQUESTED` etc.), `is_enabled` as INTEGER DEFAULT 1. Add a UNIQUE constraint on `(branch_id, role_id, notification_type)`.

### New table: `notification_batch_config`

This table stores the batching configuration for stock-related notifications. Columns: `id` as INTEGER PRIMARY KEY AUTOINCREMENT, `branch_id` as TEXT NOT NULL UNIQUE referencing branches.id, `stock_batching_enabled` as INTEGER DEFAULT 0, `stock_batch_interval_minutes` as INTEGER DEFAULT 30 (configurable by admin, range 5–120 minutes), `updated_at`.

### Migration

On migration, for every existing branch and every existing role, seed a row in `notification_preferences` for each notification type with `is_enabled = 1` so existing behavior is fully preserved. Also insert a `notification_batch_config` row per branch with batching disabled by default.

---

## Notification Types Reference

These are all the notification types that need to be configurable. Group them into categories as shown below. Each type is identified by a string key that matches the existing Socket.io event names already in the codebase.

**Stock & Inventory**
- `LOW_STOCK_ALERT` — an ingredient has fallen below its configured threshold
- `WASTAGE_LOGGED` — a kitchen staff member has logged a wastage entry
- `STOCK_INCONSISTENCY` — a receipt reopen has caused a stock inconsistency
- `STOCK_REVERSAL` — stock was reversed due to an order cancellation

**Orders & Kitchen**
- `ALL_ITEMS_COOKED` — all items for an order have been marked cooked by the kitchen (food ready signal for waiters)
- `KOT_REDISTRIBUTED` — a KOT item was manually dragged to a different kitchen in the kitchen display
- `ORDER_CANCELLED` — an active order was cancelled

**Staff & HR**
- `LEAVE_REQUESTED` — a staff member has submitted a leave request (relevant for admin and manager roles)
- `WARNING_ISSUED` — a warning has been issued to a staff member (relevant for the receiving staff member's role)

**Financial**
- `RECEIPT_VOIDED` — a receipt has been marked as void
- `RECEIPT_REOPENED` — a locked receipt has been reopened for editing

**Reservations**
- `RESERVATION_CREATED` — a new reservation has been added
- `RESERVATION_CANCELLED` — a reservation was cancelled
- `RESERVATION_NO_SHOW` — a guest was marked as no-show

**Banquet**
- `BANQUET_BOOKED` — a banquet has been booked
- `BANQUET_OVERDUE` — a banquet session has exceeded its scheduled end time

**System**
- `CONFLICT_DETECTED` — an offline sync conflict was detected and needs admin resolution

---

## UI — New Sub-Section in Restaurant Settings

Add a new item called **"Notifications"** to the Restaurant Settings left navigation panel. Position it below Audit & Activity Logs. It is accessible only to users with `CAN_CONFIGURE_SETTINGS` permission (Admin only).

### Page Layout

The page has two areas: a role selector at the top and the notification toggles below it.

**Role selector:** Show all five default roles as horizontally arranged tab-style pills — Admin, Manager, Cashier, Waiter, Kitchen Staff. The active role is highlighted with the accent color. Clicking a role tab switches the toggles below to show that role's preferences. Default selected role is Admin.

**Notification toggles area:** Below the role selector, show all notification types grouped into their categories. Each category has a heading in the yellow color (`#F0D080`) and a subtle divider below it. Each notification type within a category is a single row with the notification name on the left (in white), a short one-line description in muted text below the name, and a toggle switch on the right. The toggle reflects the current `is_enabled` value for the selected role.

Every toggle saves immediately on change — call `PUT /api/settings/notification-preferences` with `{ role_id, notification_type, is_enabled }`. Show a brief "Saved" inline feedback beside the toggle. No save button needed — auto-save on toggle.

### Stock Batching Card

Inside the Stock & Inventory category, after the individual stock notification toggles, show a separate card with a slightly different background to distinguish it visually. Title it **"Stock Alert Batching"** in white. Description in muted text: "Instead of receiving one notification per ingredient when stock is low, batch all low-stock alerts together and receive a single summary notification at a regular interval."

The card contains:
- An **Enable Batching** toggle. When off, low stock alerts fire immediately per ingredient as they do today. When on, alerts are batched.
- A **Batch Interval** input that appears only when batching is enabled. Show it as a row with the label "Send summary every" on the left, a number input in the middle (minimum 5, maximum 120, step 5), and "minutes" as a suffix label. The input has small increment/decrement arrows. Below the input show a helper note in muted text: "Low stock alerts will be collected and delivered as one summary notification every X minutes."

Saving the batching config calls `PUT /api/settings/notification-batch-config` with `{ stock_batching_enabled, stock_batch_interval_minutes }`. Auto-save on change with the same "Saved" inline feedback.

---

## Backend — Notification Filtering

### API Endpoints

**GET /api/settings/notification-preferences** — requires `ACCESS_SETTINGS`. Returns all notification preference rows for the active branch, grouped by role_id. If a row does not exist for a given role + type combination (fresh install after seeding), treat it as enabled.

**PUT /api/settings/notification-preferences** — requires `CAN_CONFIGURE_SETTINGS`. Accepts `{ role_id, notification_type, is_enabled }`. Upserts the row. Creates audit log entry `NOTIFICATION_PREFERENCE_UPDATED`. Returns the updated row.

**GET /api/settings/notification-batch-config** — requires `ACCESS_SETTINGS`. Returns the `notification_batch_config` row for the active branch. If none exists, returns defaults (`stock_batching_enabled: false, stock_batch_interval_minutes: 30`).

**PUT /api/settings/notification-batch-config** — requires `CAN_CONFIGURE_SETTINGS`. Upserts the row. Creates audit log entry `NOTIFICATION_BATCH_CONFIG_UPDATED`. Returns updated config.

### Enforcing preferences at emit time

In the server-side Socket.io emit logic, before emitting any notification event to a user's socket, check whether that notification type is enabled for that user's role in `notification_preferences`. The check should use a simple in-memory cache of the preferences per branch (invalidated on any `PUT /api/settings/notification-preferences` call) so it does not hit the database on every single notification emit.

The check happens inside `emitToBranch` or a new wrapper around it. If `is_enabled = 0` for a given role + notification type, skip emitting to sockets belonging to users of that role. Users of other roles who have it enabled still receive it normally.

### Stock alert batching logic

When `stock_batching_enabled = 1` for a branch, the `LOW_STOCK_ALERT` Socket.io event should not be emitted immediately. Instead, collect triggered low-stock ingredient names in an in-memory queue per branch. A background interval (set to `stock_batch_interval_minutes`) flushes the queue by emitting a single `LOW_STOCK_ALERT_BATCH` event with an array of all queued ingredients. If the queue is empty when the interval fires, do nothing. Clear the queue after each flush. If batching is disabled at any point, immediately stop the interval and revert to per-ingredient immediate alerts.

---

## Frontend — Notification Bell Behavior

On the frontend, the notification store needs to respect the preferences passively — since the server already filters what gets emitted, no client-side filtering is needed. However, add handling for the new `LOW_STOCK_ALERT_BATCH` event in the notification store. When this event is received, show a single notification entry saying "X ingredients are running low — [ingredient 1], [ingredient 2], and [N] more" with a warning icon in the yellow color instead of one entry per ingredient.

---

## Audit Logging

All changes to notification preferences and batch config should be logged using these action strings: `NOTIFICATION_PREFERENCE_UPDATED` (include role_name, notification_type, old value, new value) and `NOTIFICATION_BATCH_CONFIG_UPDATED` (include old and new values for both fields).

---

## Rules

- The five default roles are Admin, Manager, Cashier, Waiter, Kitchen Staff. All five must appear in the role selector regardless of whether the branch has created custom roles. Custom roles are not shown in this UI in this version.
- Notification preferences are branch-scoped. Each branch has its own independent preferences.
- Changing a role's preference takes effect immediately for all currently connected users of that role — no re-login required. The in-memory cache flush ensures this.
- Do not change how notifications are generated or triggered. Only change whether they are delivered to a given role's users.
- Do not break any existing notification behavior. The migration seeds everything as enabled so the default state matches what exists today.
- The batching config is branch-wide, not per-role. If batching is enabled, it applies to all roles that have `LOW_STOCK_ALERT` enabled.
