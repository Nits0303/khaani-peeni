# Sprint 23 — Revision 2
## Attendance Submodule + Leave Approval + Shift Fix + Calendar Marking Bug Fix

---

This is the second revision on top of the already-implemented Sprint 23 and Sprint 23 Revision 1. Do not revert or remove anything already built. All database tables, endpoints, the Manager role, warnings system, salary unlock, the staff detail modal redesign, and the attendance pills on the staff list are all staying. This revision fixes specific bugs and adds new functionality on top of what exists.

Read everything completely before touching any file.

---

## Fix 1 — Attendance marking from the staff detail modal calendar is broken

Right now clicking a calendar cell inside the staff detail modal does nothing. This needs to work. Here is exactly what should happen:

When an Admin or a user with `CAN_MANAGE_STAFF_ATTENDANCE` clicks a past or today's cell in the calendar, the system needs to check two things before deciding what popover to show.

**Check one — does a pending leave request exist for this person on this date?** Query the `leave_requests` table for a row where `user_id` matches this staff member, `date` matches the clicked date, and `status = 'PENDING'`. If yes, show the leave approval popover (described below). If no, continue to check two.

**Check two — does an approved leave already exist for this date?** If the cell is already blue (approved leave), do not open any popover. Show a non-interactive tooltip: "Leave approved for this date." Clicking a blue cell does nothing.

**If neither condition is true, show the standard attendance popover.** The popover has three large buttons: Present, Half Day, Absent. Tapping any button calls `POST /api/attendance` (which does an UPSERT — update if a record exists, insert if not) with the selected status, the staff member's user_id, the date, and `marked_by` set to the requesting user's id. On success, close the popover and update the cell color immediately without reloading the calendar.

**The leave approval popover** is a different popover that appears when there is a pending leave request on this date. It shows: "Leave requested for [formatted date]. Approve or Reject?" with two buttons — a green Approve button and a red Reject button. Clicking Approve calls `PUT /api/leave-requests/:id/approve` for the pending request's id. On success, update the cell to the Leave color (blue) and close the popover. Clicking Reject calls `PUT /api/leave-requests/:id/reject`. On success, clear the cell back to neutral (no attendance record for that date) and close the popover.

**Visual state for pending leave requests on the calendar.** A date that has a pending leave request should not look the same as an empty date. Show it with a subtle blue-tinted border or a small blue dot indicator in the corner of the cell — something that signals "action needed here" without being the same as an approved leave. Use a dashed blue border on the cell as the indicator. This way the admin can see at a glance which dates have pending leave requests waiting for a decision.

Make sure the calendar correctly re-fetches or updates its local data state after any attendance write or leave approval so the displayed colors are always accurate.

---

## Fix 2 — Shift field is non-functional, make it editable

The Shift field in the left column of the staff detail modal currently shows "Not assigned" and cannot be changed. Fix this.

The shift should be a dropdown when the Edit button in the modal header is clicked. The available shift options are:

- **Morning** — the opening shift, staff who start the day
- **Afternoon** — the midday shift, typically starts around lunch
- **Evening** — the dinner service shift
- **Night** — the closing shift, staff who end the day
- **Full Day** — covers the entire operating day
- **Split Shift** — two separate periods within the same day, common in restaurants

These are just labels. There is no time tracking attached to any of them. They exist purely for the admin's organisational reference.

When the admin clicks the Edit button in the modal header, all editable fields in the left column become interactive. The Shift field transforms into a dropdown showing the six options above, plus a "Not assigned" option at the top of the list. The Salary field shows its pencil edit icon. The admin makes their changes and clicks a Save button (which replaces the Edit button while in edit mode) or clicks Cancel to discard. On Save, call `PUT /api/staff/:id/salary-shift` with the updated shift value.

On the database side, the `shift` column in the `users` table already accepts `TEXT NULLABLE`. The existing constraint allows any string. Just make sure the six new values above are the only ones accepted — validate at the API layer that `shift` must be one of the six strings or null.

Staff members can see their own shift value in their own Profile modal but cannot change it. The shift field is read-only in the self-service profile view.

---

## New Feature — Mark Attendance Sub-Section in Restaurant Settings

Add a new sub-section under Restaurant Settings called "Mark Attendance." Position it in the Settings left navigation panel between Table Management and Staff and Role Management. It is accessible to Admin and any role with `CAN_MANAGE_STAFF_ATTENDANCE` permission, which includes Manager.

### What this sub-section does

This is a dedicated daily roll call screen. Its purpose is simple: the manager opens it once a day, looks at all staff cards, and taps the ones who showed up. That is it. No date navigation. No history. Just today.

### Header

At the very top of this sub-section, show a header bar with the current day name and full date displayed prominently — for example "Thursday, 8 May 2026." This should read the current date using the outlet's configured timezone from `outlet_config.timezone`, not the device's local time. Below the date, show a small summary line: "X of Y staff marked present today." This count updates in real time as the admin marks people.

### Staff cards

Below the header, show all active staff members for the current branch as a grid of cards. The card grid should use a responsive layout — roughly 3 to 4 cards per row depending on the modal or page width.

Each card shows the staff member's name and their role badge. Nothing else — keep the cards simple and large enough to tap comfortably.

**Card states:**

A card that has no attendance record yet for today appears in the default neutral card background color with the staff name and role badge in normal styling.

A card that is marked Present for today turns green — use a green background tint consistent with the `--fg-green` color token already in the theme (`#7ED99F` with reduced opacity as the background, or the full green as a left border accent — whichever looks better with the existing dark theme). Show a small "P" badge or a checkmark icon on the card.

A card that is marked Absent shows a red tint. Show an "A" badge.

A card that is marked Half Day shows a yellow tint. Show an "H" badge.

**Staff members with an approved leave for today do not appear on this screen at all.** Before rendering the card grid, filter out any user who has an attendance record with `status = 'LEAVE'` for today or an approved leave request for today. They are already handled — no action needed for them.

### How tapping works

**Single tap on a neutral card** — marks the staff member as Present. The card immediately turns green. Calls `POST /api/attendance` with `status = 'PRESENT'` for that user and today's date.

**Single tap on a green (Present) card** — a small popover appears anchored to the card with three options: Keep as Present, Change to Half Day, Change to Absent, and a Cancel option. This allows the admin to correct a wrong mark without needing to go into the individual staff modal. Selecting an option updates the attendance record and changes the card color accordingly. Selecting Cancel closes the popover with no change.

**Single tap on a red (Absent) or yellow (Half Day) card** — same popover with the three status options plus Cancel.

This design means the fastest workflow is: tap once for everyone who came in (they all turn green), and then tap any card that needs correction to change it. The popover only appears as a secondary action.

### Real-time updates

If another device (another manager's tablet) marks attendance at the same time, the cards on this screen should reflect those changes. Listen for the existing `ATTENDANCE_MARKED` Socket.io event that the server already emits after a successful attendance write. On receiving this event, update the relevant card's color without a full page reload.

### No navigation, no history

This sub-section only shows today. There is no way to go back to a previous date from here. Historical attendance is managed from the individual staff detail modal in the Staff and Role Management section. Keep this screen focused and simple.

---

## Leave Request Approval Logic — Complete Implementation

The leave approval flow needs to be fully wired up end to end. Here is the complete picture.

### Staff side — submitting a request

A staff member goes to their own Profile modal. In the Leave Request section, they see a form: a date picker (today or any future date only, past dates are disabled), a type selector (Full Day or Half Day), an optional reason text area, and a Submit button. Submitting calls `POST /api/leave-requests`. On success, show "Leave request submitted. Awaiting approval." and add the request to the list below the form immediately.

The list below shows all their requests, newest first. Each row shows the date, the type badge, the status (Pending in yellow, Approved in green, Rejected in red), the reason if any, and who reviewed it and when for approved or rejected ones. Paginate at ten rows per page.

### Admin/Manager side — seeing and approving requests

**In the staff detail modal calendar:** When a staff member has a pending leave request for a future or past date, that date cell on the admin's calendar view for this person shows a dashed blue border around the cell (the "action needed" indicator described in Fix 1). Clicking that cell shows the leave approval popover with Approve and Reject buttons as described in Fix 1. This is the primary approval mechanism.

**In the staff detail modal Leave Requests section:** The list of leave requests for this staff member shows all requests. Pending ones have an Approve button (green) and Reject button (red) inline on the row. This is a secondary approval path for admins who prefer a list view over a calendar view. Both paths call the same endpoints.

**Notification for Admin/Manager when a leave is requested:** When a staff member submits a leave request, emit a Socket.io event to all users with `CAN_MANAGE_LEAVE_REQUESTS` permission in the same branch. In the notification bell, show: "[Staff Name] requested [Full Day / Half Day] leave for [date]." Tapping the notification opens the staff detail modal for that person with the calendar visible. Use `emitToBranch` for this event and filter on the frontend to only show the notification to users with the relevant permission.

### What approval does to the attendance record

When a leave request is approved by clicking Approve (from either the calendar popover or the leave requests list):

If the leave date is in the future — create an attendance record in advance with `status = 'LEAVE'` and `marked_by` set to the approving user. When the attendance submodule opens on that future date, this person will not appear in the card grid.

If the leave date is today or in the past and an attendance record already exists for that date — update the existing record to `status = 'LEAVE'`.

If the leave date is today or in the past and no attendance record exists — create one with `status = 'LEAVE'`.

All of this must happen inside a single database transaction: update the leave request status to APPROVED, then do the attendance UPSERT, then commit. Use the `syncLeaveOnAttendance` helper function that was established in the original Sprint 23 prompt.

When a leave request is rejected — only update the leave request status to REJECTED. Do not create or modify any attendance record.

---

## How the calendar should look for a staff member's own profile

When a staff member looks at their own attendance calendar in their Profile modal, pending leave requests they have submitted should appear with the same dashed blue border indicator that the admin sees. This shows them which of their future dates are awaiting approval. Approved leaves show the full blue cell color. Rejected requests show nothing (no cell color, no indicator — just neutral, as if no request was made).

---

## API additions for this revision

**`GET /api/attendance/today`** — requires `CAN_MANAGE_STAFF_ATTENDANCE`. Returns all active staff for the current branch with their attendance status for today. Each item in the response includes user_id, name, role_name, and today's attendance status (PRESENT, ABSENT, HALF_DAY, LEAVE, or null if no record). Filter out staff who have an approved leave for today before returning. This is the single endpoint that powers the Mark Attendance sub-section card grid.

**`GET /api/leave-requests/pending`** — requires `CAN_MANAGE_LEAVE_REQUESTS`. Returns all pending leave requests for the active branch, ordered by date ascending. Each item includes user_id, user_name, date, leave_type, and reason. This powers the notification count badge if you want to show a number on the Mark Attendance nav item or on the bell.

For the calendar's pending leave indicators, update the `GET /api/attendance` endpoint (the one that returns attendance data for a specific user and month) to also return the leave requests for that user in that month. Add a `leave_requests` array alongside the `attendance` array in the response. Each item in this array includes date, leave_type, and status. The frontend uses this to draw the dashed blue border on pending dates and the blue fill on approved dates.

Make sure `POST /api/attendance` emits an `ATTENDANCE_MARKED` Socket.io event with the user_id, date, status, and branch_id after a successful write. If this event is not already being emitted, add it now. The Mark Attendance sub-section listens for this event to update card colors in real time.

Add a new Socket.io event `LEAVE_REQUESTED` that is emitted when a staff member submits a leave request. Emit it to all users in the branch using `emitToBranch`. The notification store on the frontend listens for this and creates a notification for users with `CAN_MANAGE_LEAVE_REQUESTS`.

---

## What the experience looks like after this revision

A manager opens Restaurant Settings in the morning. They see "Mark Attendance" in the left nav. They click it. The screen shows today's date — "Thursday, 8 May 2026" — and a grid of staff cards, all neutral. One staff member, Nitya, requested leave for today and it was already approved, so her card does not appear. The manager taps each card for staff who arrived. The cards turn green one by one. One person is on half day — the manager taps their card, the popover appears, they select Half Day, the card turns yellow. Done. The summary at the top reads "6 of 7 staff marked present today."

Later, a waiter opens their Profile modal and submits a leave request for next Monday. The manager gets a notification in their bell. They open the staff detail modal for that waiter, navigate to next Monday on the calendar, and see a dashed blue border on that cell. They click it, see "Leave requested — Approve or Reject?", and tap Approve. The cell turns blue. On Monday morning, that waiter's card will not appear in the Mark Attendance grid.

An admin opens a staff member's modal and clicks on a past date that was incorrectly marked Absent. The popover shows Present, Half Day, Absent. They tap Present. The cell turns green. The attendance log table below updates immediately.

The admin clicks Edit in the staff modal header. The Shift field becomes a dropdown. They select "Evening." They click Save. The shift now shows "Evening" in the left column.

---

## Things that must not break

Everything from Sprint 23 and Revision 1 must continue working — the Manager role, permissions, salary unlock, warnings, the staff detail modal two-column layout, the attendance pills on the staff list rows, and the leave request form in the staff's own profile. We are only adding the new sub-section, fixing the calendar click bug, completing the leave approval wiring, and making shift editable.

Do not touch billing, receipts, orders, stock, analytics, infrastructure, or branch management.