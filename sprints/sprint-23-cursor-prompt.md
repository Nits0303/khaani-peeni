# Sprint 23 — Enhanced Staff Management System

You are working on the khaani-peeni Restaurant POS desktop application. Sprints 1 through 22 are complete. This sprint introduces Sprint 23: the Enhanced Staff Management System, which adds salary tracking, attendance marking, leave management, and a disciplinary warnings system. It also introduces a fifth default role called Manager.

This sprint is purely additive. No existing auth, billing, receipt, order, menu, stock, analytics, or infrastructure logic is modified or removed. Everything built in Sprints 1 through 22 continues to work exactly as before.

Read this entire document completely before writing a single line of code. Every decision has been pre-made. Follow them precisely.

---

## Before you write anything — four things to locate first

Before touching any feature code, find and note the exact file paths for these four things in the existing codebase:

**One:** The function that seeds default roles when a new branch is created. This was written in Sprint 22 as part of the branch creation flow. It probably lives in a server-side service or route handler for `POST /api/branches` and inserts four rows into the `roles` table (Admin, Cashier, Waiter, Kitchen Staff) for the new branch. You will be adding a fifth role (Manager) to this same function. Do not create a new seeding function — find the existing one and add to it.

**Two:** The master permissions type or constant in the codebase. This is the TypeScript source of truth for all permission flag strings — it might be a `const PERMISSIONS = { ... }` object, a `type PermissionFlag = '...' | '...'` union, or an enum. It was established in the early sprints and used by the permission-checking middleware. You will be adding three new flags to it. Do not define the new flags anywhere else before updating this file — TypeScript will not accept undeclared permission strings in the middleware.

**Three:** The `emitToUser` function. This was introduced in Sprint 6 and refactored in Sprint 22 when `emitToAll` became `emitToBranch`. Confirm that `emitToUser(userId, eventName, payload)` still exists and is still exported from the socket utility file. You will use it to push `WARNING_ISSUED` notifications. If it was accidentally removed or renamed during Sprint 22, restore it now before proceeding.

**Four:** The notification Zustand store. This is where Socket.io event listeners are registered and notification state is managed for the notification bell. Sprint 23 adds a new notification type here. Find the file and understand its structure before you write any notification code.

---

## Part 1 — The Manager Role

Add Manager as the fifth default role to the system. It is a branch-scoped role like the other four. Every branch must have it.

The Manager's permission set is exactly: all permissions that Cashier has, plus `CAN_MANAGE_STAFF_ATTENDANCE`, `CAN_MANAGE_LEAVE_REQUESTS`, and `CAN_CREATE_WARNING`. Manager explicitly does not have `ACCESS_ANALYTICS`, `CAN_CONFIGURE_SETTINGS`, `CAN_MANAGE_ROLES`, `CAN_MANAGE_STAFF`, `CAN_VOID_RECEIPT`, or `CAN_REOPEN_BILLED_ORDER`.

When you seed the Manager role, set `is_default = 1` and `role_key = 'MANAGER'`. The `is_default = 1` flag means the existing role deletion guard — which should already block deletion of default roles — will protect Manager automatically. Confirm that guard exists in the role delete endpoint before continuing.

For the migration, you need to seed the Manager role into every branch that already exists in the database. Query the `branches` table to get all branch IDs, then for each branch insert the Manager role row and its permission rows. This is the same loop pattern Sprint 22 used to seed roles for existing branches when it introduced `role_key`. Use the same approach.

For new branches created after this migration, the branch creation function you found in step one above needs the Manager role added to it so every new branch gets all five default roles going forward.

Now add the three new permission flags to the master permissions type you found in step two. The flags are `CAN_MANAGE_STAFF_ATTENDANCE`, `CAN_MANAGE_LEAVE_REQUESTS`, and `CAN_CREATE_WARNING`. After updating the type, add all three to the default Admin role's permission seed. Admin has all permissions — this is just making the list complete.

### What Manager can and cannot see

These restrictions are enforced at both the UI layer and the API layer. Do not rely on only one.

On the Dashboard, Manager can see everything — the daily overview card, summary details, sales graph, top selling products, recent activity, notice board, and live table grid. The one thing Manager cannot see is the analytics KPI summary section. This is the block of metric cards that shows figures like total revenue, total orders, average order value, paid vs not paid ratio, reopened receipt count, and voided receipt count. In the Dashboard component, this section should already be conditionally rendered based on `ACCESS_ANALYTICS` permission — or if it is not, add that condition now: `{hasPermission('ACCESS_ANALYTICS') && <AnalyticsSummaryCards />}`. Do not hide other parts of the Dashboard. Only this specific section.

The Analytics sidebar item and the entire Analytics page are hidden from Manager because Manager does not have `ACCESS_ANALYTICS`. This should already work via the existing permission-based sidebar rendering — no changes needed if that logic is in place.

In Restaurant Settings, Manager can access the Settings page (`ACCESS_SETTINGS` is granted) but only sees Table Management, and the Staff and Role Management sub-section. System Configuration, Business Configuration, and Billing Preferences are all hidden. This is a UI-level filter on the Settings page's sub-section list.

Within Staff and Role Management, Manager sees the staff list but with no create, edit, or deactivate buttons. Every action button on staff rows that requires `CAN_MANAGE_STAFF` is hidden. The row itself is still clickable to open the Staff Detail View (described later). In the Roles tab, Manager can see the list but the Admin role card is completely hidden — filter out any role where `role_key = 'ADMIN'` before rendering. Manager sees no create, edit, or delete buttons for roles.

---

## Part 2 — Database Migration

Create a new Drizzle migration file (e.g. `0008_sprint23_staff_management.sql` or the next number in your sequence). This migration is purely additive. Here is everything it does.

On the `users` table, add two new columns: `base_salary INTEGER DEFAULT 0` and `shift TEXT NULLABLE`. The shift column accepts one of three string values: `MORNING`, `EVENING`, or `FULL_DAY`, or null if not assigned. Do not recreate or redefine any other column on `users` — Sprint 22 already added `branch_id` and `is_super_admin` to this table and those must remain untouched.

Create a new table called `attendance`. Its columns are: `id INTEGER PRIMARY KEY AUTOINCREMENT`, `user_id INTEGER NOT NULL` referencing `users.id`, `branch_id TEXT NOT NULL` referencing `branches.id`, `date TEXT NOT NULL` (stored as YYYY-MM-DD, no time component), `status TEXT NOT NULL` (one of PRESENT, ABSENT, HALF_DAY, or LEAVE), `marked_by INTEGER NOT NULL` referencing `users.id`, `notes TEXT` nullable, `created_at`, and `updated_at`. Add a UNIQUE constraint on `(user_id, date)` — user IDs are globally unique integers even in the multi-branch setup, so this correctly prevents duplicate entries per person per day.

Create a new table called `leave_requests`. Its columns are: `id INTEGER PRIMARY KEY AUTOINCREMENT`, `user_id INTEGER NOT NULL` referencing `users.id`, `branch_id TEXT NOT NULL` referencing `branches.id`, `date TEXT NOT NULL` (YYYY-MM-DD), `leave_type TEXT NOT NULL` (FULL_DAY or HALF_DAY), `status TEXT NOT NULL DEFAULT 'PENDING'` (PENDING, APPROVED, or REJECTED), `reason TEXT` nullable, `reviewed_by INTEGER` nullable referencing `users.id`, `reviewed_at TEXT` nullable, `created_at`, and `updated_at`. Add a UNIQUE constraint on `(user_id, date)`.

Create a new table called `warnings`. Its columns are: `id INTEGER PRIMARY KEY AUTOINCREMENT`, `user_id INTEGER NOT NULL` referencing `users.id`, `branch_id TEXT NOT NULL` referencing `branches.id`, `message TEXT NOT NULL`, `severity TEXT NOT NULL` (LOW, MEDIUM, or HIGH), `created_by INTEGER NOT NULL` referencing `users.id`, and `created_at`. Notice there is no `updated_at` on this table — warnings are immutable. Do not add `updated_at` to warnings even if your schema helper offers it as a default.

Add these indexes: `idx_attendance_user_date` on `attendance(user_id, date)`, `idx_attendance_branch_date` on `attendance(branch_id, date)`, `idx_leave_user_date` on `leave_requests(user_id, date)`, `idx_leave_branch_status` on `leave_requests(branch_id, status)`, `idx_warnings_user` on `warnings(user_id)`, `idx_warnings_branch` on `warnings(branch_id)`.

Finally, seed the Manager role into all existing branches as described in Part 1.

---

## Part 3 — Staff Profile Modal: New Tabs

The Profile modal currently has two tabs — Basic Details and Account Details. This sprint adds two more tabs: Attendance and Leave Requests.

One important architectural note before you start: the currently displayed month for the Attendance calendar is navigation state that must persist while the modal is open. Declare a `currentMonth` state variable (defaulting to the current month) at the Profile modal level — not inside the Attendance tab component. Pass it down as a prop with a setter. This way, when the user switches between tabs and comes back to Attendance, the calendar does not reset to the current month.

### Basic Details tab additions

Add the following read-only fields below the existing ones: Role (confirm it already shows — add it if not), Branch Name (read from the Zustand auth store's `branch_name` field), Shift (show the value as "Morning", "Evening", or "Full Day" if set, or "Not assigned" in muted text if null), and Salary. The Salary field always displays as `₹ ****` by default regardless of the actual value. Next to it, show a small eye/lock icon button. Clicking this button opens the salary unlock flow described in Part 5.

### Attendance tab

This tab shows a monthly calendar for the logged-in user. The calendar defaults to the current month. Left and right arrow buttons navigate between months. Navigation into future months is disabled — the right arrow is non-functional when the displayed month is the current month. Navigation further than 12 months into the past is also disabled.

Each day in the calendar is a cell. Color the cell based on the attendance status for that day: green (`#7ED99F`) for PRESENT, red (`#F07070`) for ABSENT, yellow (`#F0D080`) for HALF_DAY, blue (`#7EC8E3`) for LEAVE. Days with no record yet use the card background color and show no status indicator. Show a one-letter label inside the cell for days that have a record: P, A, H, or L. Below the calendar show a monthly summary line: "This month: X Present, X Absent, X Half Day, X Leave."

Fetch data from `GET /api/attendance/my?month=YYYY-MM`. This endpoint returns all attendance records for the logged-in user for that month, scoped to the active branch from their JWT.

### Leave Requests tab

This tab has two parts: a form at the top and a list below.

The form has a date picker restricted to today and future dates only — past dates are not selectable in the UI and the server also rejects them. A leave type selector with Full Day and Half Day options. An optional textarea for the reason. A submit button. On successful submission, show a toast "Leave request submitted. Awaiting approval." and refresh the list below.

The list shows all leave requests for the logged-in user, sorted by date descending, paginated at 10 per page. Each row shows the date formatted as DD/MM/YYYY, a leave type badge, a status badge (PENDING in yellow, APPROVED in green, REJECTED in red), the reason if provided in muted text, and the reviewed date in muted text for approved or rejected requests. If no requests exist, show "No leave requests yet."

---

## Part 4 — Staff Detail View in Settings

In the Staff and Role Management sub-section of Restaurant Settings, clicking a staff row currently opens an edit modal. Change this behavior: clicking the row now opens the Staff Detail View. The edit functionality moves to an explicit Edit button inside the Staff Detail View header (visible only to Admin, not Manager). The deactivate action also moves to the Staff Detail View header as a button (Admin only).

The Staff Detail View is a full-width panel or large modal — whichever matches the pattern used elsewhere in Settings for similar detail views. It has a header showing the staff member's name, username, role badge, and shift badge if set. Below the header are four tabs: Profile, Attendance, Leave Requests, and Warnings.

### Profile tab

Shows the staff member's full name, username, role, branch, shift, and salary. The salary field works identically to the self-service version: always displays as `₹ ****`, with an unlock icon that triggers the salary unlock flow (Part 5). Admin can edit `base_salary` and `shift` from here via the Edit button in the view header. Manager sees this tab in read-only mode with no edit actions.

### Attendance tab (Admin and Manager with CAN_MANAGE_STAFF_ATTENDANCE)

Same monthly calendar view as the self-service version, but with the ability to click on any past or present day cell to mark or update attendance. Future day cells are visually dimmed and are not clickable. Clicking a past or present day opens a small popover with a status selector (PRESENT, ABSENT, HALF_DAY, or LEAVE) and an optional notes field. Confirming calls the attendance UPSERT endpoint.

One important side effect: if the Admin or Manager sets the status to LEAVE for a particular date, the server must check in the same transaction whether a leave request exists for this user on this date. If one does, automatically set its status to APPROVED and set `reviewed_by` to the current user and `reviewed_at` to now. This cross-table update must happen inside a single SQLite transaction — not two sequential async calls.

### Leave Requests tab (Admin and Manager with CAN_MANAGE_LEAVE_REQUESTS)

Shows all leave requests for this staff member. Each PENDING request has an Approve button (green) and a Reject button (red). Approving a leave request calls the approve endpoint, which in turn performs the attendance UPSERT (INSERT OR REPLACE in SQLite terms — not a plain INSERT) to set the attendance status to LEAVE for that date. If a record already exists for that date, it is updated. If none exists, it is inserted. This must not fail due to the unique constraint. Approved and rejected requests show the reviewer name and the reviewed timestamp.

### Warnings tab (Admin and Manager)

Shows all warnings for this staff member. Each row shows the severity badge (LOW in blue `#7EC8E3`, MEDIUM in yellow `#F0D080`, HIGH in red `#F07070`), the warning message, the name of the person who issued the warning, and the created timestamp. Admin can delete a warning using a trash icon with a ConfirmationModal. Manager sees warnings in read-only mode with no delete action.

### Self-view restriction for Manager

If the logged-in user is a Manager and they open the Staff Detail View for their own user account (i.e. the staff row they clicked is themselves), do not show the Staff Detail View. Instead show a brief info message or simply disable clicking their own row. They manage their own attendance and leave through the self-service Profile modal, not through the Staff Detail View.

---

## Part 5 — Salary Unlock Flow

The salary field in both the self-service Profile modal (Basic Details tab) and the Staff Detail View (Profile tab) always renders as `₹ ****` by default. An eye or lock icon button sits next to it.

When the user clicks the unlock icon, open a small modal or popover titled "Verify identity to view salary." It has two tabs: Password and PIN.

On the Password tab, show a password input. On confirm, call `POST /api/auth/verify-password` with the submitted password. The server bcrypt-compares it against the requesting user's own `password_hash` — not the staff member's hash, the requester's own hash. If it matches, the response is `{ success: true, salary: <the actual integer in paise> }`. If it does not match, return 401 with message "Incorrect password."

On the PIN tab, show a numeric PIN pad (the same UI component as the PIN login screen). On confirm, call `POST /api/auth/verify-pin` with the submitted PIN. Compare against the requesting user's own PIN. If the user has no PIN (`pin` column is null), return a specific error with code `NO_PIN_CONFIGURED` and show the message "No PIN configured for your account. Please use password verification." If the PIN matches, the response is `{ success: true, salary: <integer in paise> }`.

When the response comes back with `success: true`, hide the `****` display and show the actual salary formatted in the outlet currency (e.g. `₹ 25,000`). Start a 30-second countdown timer displayed next to the salary as "Hiding in 28s." After 30 seconds, automatically re-mask back to `****` and re-show the lock icon. The user can click the lock icon at any time to re-mask immediately without waiting.

This 30-second reveal state lives entirely in React component state — a boolean `salaryRevealed` and the actual salary value. It is not stored anywhere persistent. When the modal closes and reopens, the salary is masked again.

When the Admin is viewing another staff member's profile in the Staff Detail View and clicks the unlock icon, the same flow applies — the Admin verifies their own identity (their own password or PIN), and on success the server returns the target staff member's salary (not the Admin's). The `verify-password` and `verify-pin` endpoints always verify the requester's credentials, but `GET /api/staff/:id/salary` returns the target staff member's salary. Keep these as two separate calls: first verify identity, then (on success) call the salary fetch endpoint.

So the flow is: click unlock → verify popover → `POST /api/auth/verify-password` (or verify-pin) → on 200, call `GET /api/staff/:id/salary` → display result for 30 seconds. For the self-service case (user viewing their own salary), `id` is their own user ID.

`GET /api/staff/:id/salary` requires authentication. It returns `{ salary: <integer in paise> }`. It is only callable for users in the active branch. It does not require special permissions beyond being authenticated — the salary unlock flow itself is the security gate.

### Rate limiting on the verify endpoints

Declare a module-level Map (outside all handler functions, at the top of the auth routes file) to track failed verification attempts: `const verifyRateLimits = new Map<number, { count: number; resetAt: number }>()`. After 5 failed attempts within a 10-minute window for a given `user_id`, return 429 with "Too many failed attempts. Please wait 10 minutes before trying again." Reset the counter after 10 minutes have elapsed since the first failed attempt.

---

## Part 6 — Warning Assignment System

At the very top of the Staff and Role Management sub-section in Restaurant Settings — above the Staff tab and Roles tab — add a compact "Issue a Warning" card. It is visible to Admin always and to Manager if they have `CAN_CREATE_WARNING` (which Manager does by default). It is not visible to any other role.

The card has a heading "Issue a Warning" in red (`#F07070`). It contains an inline horizontal form with four elements: a staff member selector (showing all active staff in the current branch — when rendered by a Manager, exclude any staff whose role has `role_key = 'ADMIN'`), a severity selector (LOW, MEDIUM, HIGH), a text input for the warning message, and an Issue Warning button in red.

On submit, validate all fields are filled, then call `POST /api/warnings`. On success, show "Warning issued to [staff name]." and reset the form.

The API for `POST /api/warnings` has one important guard: a Manager cannot issue a warning to a user whose role has `role_key = 'ADMIN'`. Check this server-side by joining the target user's `role_id` to the `roles` table and checking `role_key`. Do not check by role name (e.g. do not check `name = 'Admin'`) because branch admins may have renamed the role. Use `role_key = 'ADMIN'` which is immutable. If the requester is a Manager and the target is an Admin, return 403.

After creating the warning, emit `WARNING_ISSUED` via `emitToUser` targeting the warned staff member's user ID. The payload should include `severity`, the issuer's name, and the first 100 characters of the message.

On the staff member's device, the `WARNING_ISSUED` Socket.io event is received by the notification Zustand store. Add `WARNING_ISSUED` as a new notification type in that store's event listener setup (the same file you located at the start of this prompt). The notification shows with `AlertTriangle` icon from lucide-react in red, the message "[Severity] warning issued by [issuer name]: [truncated message]", and navigates to the user's own Profile modal opened to the Warnings tab when clicked.

---

## Part 7 — API Endpoints

All endpoints use `branchContextMiddleware` (from Sprint 22) and scope every database query with `WHERE branch_id = req.branch.id`.

**GET /api/attendance/my** — any authenticated user. Accepts `?month=YYYY-MM`. Returns attendance records for the requesting user in that month, scoped to their branch. Returns an array of `{ date, status, notes, marked_by_name }`.

**GET /api/attendance** — requires `CAN_MANAGE_STAFF_ATTENDANCE`. Accepts `?user_id=` and `?month=YYYY-MM`. Returns attendance for the specified user in that month, confirming the user belongs to the active branch before returning data.

**POST /api/attendance** — requires `CAN_MANAGE_STAFF_ATTENDANCE`. Accepts `user_id`, `date` (YYYY-MM-DD), `status`, and optional `notes`. Validates that `date` is not in the future using the outlet timezone from `outlet_config.timezone` — use a timezone-aware date library (`dayjs` with `dayjs-plugin-timezone` is already likely in the project) to compute today's date in the outlet timezone and compare. Performs an UPSERT: if a record exists for `(user_id, date)`, update it; if not, insert. Sets `marked_by` to `req.user.id` and `branch_id` to `req.branch.id`. If `status === 'LEAVE'`, runs the leave request auto-approve in the same transaction (see attendance → leave sync below). Creates audit log `ATTENDANCE_MARKED`. Returns the upserted record.

**Attendance → leave sync (shared logic, not a separate endpoint):** Extract this into a helper function `syncLeaveOnAttendance(userId, date, reviewerId, branchId, db)` that runs inside the same transaction as the attendance write. It does: check if a leave request exists for `(user_id, date)` with status `PENDING`. If yes, set its status to `APPROVED`, `reviewed_by` to `reviewerId`, `reviewed_at` to now. If no pending leave request exists, do nothing. This function is called from both `POST /api/attendance` (when status is LEAVE) and `PUT /api/leave-requests/:id/approve`. Both must call it inside their respective transactions.

**GET /api/leave-requests/my** — any authenticated user. Returns paginated leave requests for the requesting user, ordered by date descending. Accepts `?page=` and `?limit=`.

**GET /api/leave-requests** — requires `CAN_MANAGE_LEAVE_REQUESTS`. Accepts optional `?user_id=`, `?status=`, and pagination params. Returns leave requests for the branch.

**POST /api/leave-requests** — any authenticated user. Accepts `date`, `leave_type`, and optional `reason`. Server validates `date` is today or future using outlet timezone (same timezone check as attendance). Checks the unique constraint is not violated (return a clear error "A leave request already exists for this date" if it is). Creates record with `status = 'PENDING'`. Creates audit log `LEAVE_REQUEST_SUBMITTED`. Returns the created request.

**PUT /api/leave-requests/:id/approve** — requires `CAN_MANAGE_LEAVE_REQUESTS`. Validates the request belongs to the active branch. In a single transaction: sets status to `APPROVED`, sets `reviewed_by` and `reviewed_at`, then calls `syncLeaveOnAttendance` to upsert the attendance record with status LEAVE. Creates audit log `LEAVE_REQUEST_APPROVED`. Returns the updated request.

**PUT /api/leave-requests/:id/reject** — requires `CAN_MANAGE_LEAVE_REQUESTS`. Sets status to `REJECTED`, sets `reviewed_by` and `reviewed_at`. Does not touch attendance. Creates audit log `LEAVE_REQUEST_REJECTED`. Returns the updated request.

**GET /api/warnings** — any authenticated user. If the user has `CAN_CREATE_WARNING` permission or is Admin, accepts `?user_id=` query parameter and returns that user's warnings. If the user is a regular staff member without that permission, ignores any `user_id` param and always returns only their own warnings. Always scoped to active branch.

**POST /api/warnings** — requires `CAN_CREATE_WARNING`. Accepts `user_id`, `severity`, `message`. Validates target user exists and belongs to active branch. Checks the Admin protection rule using `role_key = 'ADMIN'` as described in Part 6. Creates warning. Creates audit log `WARNING_ISSUED`. Calls `emitToUser` for the warned user. Returns the created warning.

**DELETE /api/warnings/:id** — requires `CAN_MANAGE_STAFF` (Admin only). Validates warning belongs to active branch. Hard deletes. Creates audit log `WARNING_DELETED`. Returns success.

**POST /api/auth/verify-password** — authenticated. Accepts `{ password }`. Fetches the requesting user's `password_hash` from the database. Uses bcrypt to compare. Returns `{ success: true }` on match (salary NOT returned here — see verify flow below). Returns 401 on mismatch. Apply the rate limiting Map described in Part 5.

**POST /api/auth/verify-pin** — authenticated. Accepts `{ pin }`. Fetches the requesting user's `pin` column. If null, return `{ success: false, code: 'NO_PIN_CONFIGURED' }`. If match, return `{ success: true }`. Apply the same rate limiting Map.

**GET /api/staff/:id/salary** — authenticated. Validates the target user belongs to the active branch. Returns `{ salary: <integer in paise> }`. No special permissions required beyond authentication — the verify flow is the gate. This endpoint is only called by the frontend after a successful verify-password or verify-pin response.

**PUT /api/staff/:id/salary-shift** — partially restricted. Anyone can update their own shift (self-edit). Only users with `CAN_MANAGE_STAFF` can update another user's shift. Only users with `CAN_MANAGE_STAFF` can update `base_salary` for anyone. Enforce this logic: if `base_salary` is present in the request body and the requesting user does not have `CAN_MANAGE_STAFF`, return 403. If the requesting user is editing someone other than themselves without `CAN_MANAGE_STAFF`, return 403. Creates audit log `STAFF_SALARY_UPDATED` if salary was changed, `STAFF_SHIFT_UPDATED` if shift was changed (create both if both changed). Returns the updated user object — do not include `base_salary`, `password_hash`, or `pin` in the response.

---

## Part 8 — Important Things That Must Not Break

The standard `GET /api/staff` endpoint must not include `base_salary` in its response. This field is sensitive and is only accessible through the dedicated salary fetch flow. Audit your Drizzle select query for this endpoint and ensure `base_salary` is not in the selected columns.

The existing staff edit flow that currently lives in a modal must not be broken. The edit modal's content moves to the Staff Detail View's Profile tab, accessible via an Edit button in the view header. Make sure the edit form still saves to the same `PUT /api/staff/:id` endpoint with the same fields it saved before — just from a different UI location.

All four new audit log entries (`ATTENDANCE_MARKED`, `LEAVE_REQUEST_APPROVED`, `LEAVE_REQUEST_REJECTED`, `WARNING_ISSUED`) plus the full list from the original spec (`ATTENDANCE_UPDATED`, `LEAVE_REQUEST_SUBMITTED`, `WARNING_DELETED`, `STAFF_SALARY_UPDATED`, `STAFF_SHIFT_UPDATED`, `MANAGER_ROLE_SEEDED`) must include `branch_id` from `req.branch.id`, consistent with the audit log pattern established in Sprint 22.

The `WARNING_ISSUED` Socket.io event uses `emitToUser` (which you confirmed exists in step three at the top of this prompt). Do not call `emitToBranch` for this event — it must be targeted only at the warned user's sockets, not broadcast to the whole branch.

Do not add a `WARNING_ISSUED` event handler anywhere in the global Socket.io branch event listeners. It belongs only in the notification Zustand store's listener setup.

---

## Part 9 — What the System Looks Like After This Sprint

A staff member with the Manager role logs in. They see the Dashboard without the analytics KPI summary block. The Analytics sidebar item is absent. In Settings, they can access Staff and Role Management where they see all staff rows (clickable to open Staff Detail View), the Roles tab without the Admin role card, and the Warning Assignment card at the top. They cannot create, edit, or deactivate staff. They can mark attendance and approve leave requests via the Staff Detail View.

An Admin opens a staff member's profile in the Staff Detail View. They click the salary unlock icon, verify with their password, and the salary is shown for 30 seconds then re-masks automatically. They can edit the salary and shift using the Edit button in the view header.

A Manager issues a LOW warning to a Cashier via the Warning Assignment card. The Cashier immediately receives a red warning notification in their notification bell. They open their Profile modal, go to the Warnings tab, and see the warning listed there.

A Waiter submits a leave request for next Friday from their Profile modal's Leave Requests tab. The request appears as PENDING. A Manager opens the Waiter's Staff Detail View, goes to Leave Requests, and approves it. The approval automatically creates an ABSENT→LEAVE attendance record for that date. The Waiter's calendar on that Friday now shows the LEAVE color.

A fresh install or a new branch created through the BMS module automatically seeds all five default roles including Manager. Every branch has Manager from creation.