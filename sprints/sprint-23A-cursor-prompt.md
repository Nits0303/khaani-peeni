# Sprint 23 — Revision Prompt
## Staff Modal Redesign + Attendance System

---

This is a revision on top of the already-implemented Sprint 23. Do not revert or remove anything that Sprint 23 built — the database tables, API endpoints, permission flags, Manager role, warnings system, and leave request logic are all staying. What we are doing here is redesigning specific parts of the UI and adding the attendance marking flow that was not fully implemented in the original sprint. Read everything before touching any file.

---

## Change 1 — Remove the edit icon from the staff list row

Right now each staff row in the Staff tab has a pencil (edit) icon on the right side. Remove it. The row itself is already clickable and opens the staff detail modal, so the icon is redundant. The edit functionality lives inside the modal. Keep the deactivate icon on the row if it exists there — only remove the pencil edit icon.

---

## Change 2 — Redesign the staff detail modal

The current modal has tabs — Profile, Attendance, Leave Requests, Warnings. We are removing the tab structure entirely and turning this into a single scrollable unified modal with everything visible at once without switching between sections.

The modal should feel like a well-organised staff profile card, not a settings panel. Here is the layout:

**Header area at the top of the modal.** Show the staff member's name large, their username below it in muted text, and two badges next to each other — their role badge and their Active/Inactive status badge. On the right side of the header, show an Edit button and a Deactivate button. The Edit button is visible to Admin only. The Deactivate button is visible to Admin only. The close (X) button sits at the far right.

**Below the header, the modal body splits into two columns.**

The left column is narrower and shows static profile information. It contains:

- Role — label and value
- Branch — label and value  
- Shift — label and value, showing "Not assigned" in muted text if no shift is set
- Salary — label, then `₹ ****` as the masked value, then an eye icon button right next to it. When Admin clicks the eye icon, it triggers the salary unlock flow that was already built in Sprint 23 (the verify-password / verify-pin popover). On successful unlock, replace the `****` with the actual formatted amount and show a "Hiding in 30s" countdown. Next to the eye icon, also show a small pencil icon that is only visible to Admin. Clicking the pencil icon makes the salary field editable inline — a number input replaces the masked display. The admin types the new amount and presses Enter or clicks a small save checkmark to confirm. This calls `PUT /api/staff/:id/salary-shift` with the new base_salary value. On save, re-mask the field back to `****`. If the admin clicks away without saving, discard the change and go back to masked display.

The right column is wider and contains three sections stacked vertically, separated by subtle dividers:

**Section one — Attendance.** This is described in full detail in Change 3 below.

**Section two — Leave Requests.** Show the last five leave requests for this staff member in a compact list. Each row shows the date formatted as DD MMM YYYY, a Full Day or Half Day badge, and a status badge — Pending in yellow, Approved in green, Rejected in red. For Pending requests, show an Approve button and a Reject button inline on the same row. Clicking Approve calls the approve endpoint. Clicking Reject calls the reject endpoint. Below the list, if there are more than five requests, show a subtle "View all" text link that expands the list to show everything. If no requests exist, show "No leave requests" in muted text.

**Section three — Warnings.** Show all warnings for this staff member. Each warning is a compact card showing the severity badge (LOW in blue, MEDIUM in yellow, HIGH in red), the warning message text, who issued it, and when. Admin can delete a warning using a small trash icon on each card with a confirmation prompt. Manager sees this section in read-only mode with no delete option. If no warnings exist, show "No warnings on record" in muted text. Below all the warning cards, show an "Issue Warning" inline form — a staff member selector pre-filled to this person (non-editable since we are already inside their modal), a severity dropdown (LOW, MEDIUM, HIGH), a text input for the message, and a red Issue Warning button. This replaces the need for the standalone Warning Assignment card at the top of the page for the per-person case.

---

## Change 3 — Attendance section inside the staff detail modal

This is the attendance section that goes in the right column of the redesigned modal described above.

At the top of this section, show a heading "Attendance" and a month navigator — a left arrow, the current month and year in the centre (e.g. "July 2026"), and a right arrow. By default, open to the current month. The right arrow is disabled when viewing the current month. The left arrow is disabled when the displayed month is earlier than the staff member's join date or three years back from today, whichever is more recent.

Below the navigator, show a compact monthly calendar grid. Seven columns for the days of the week, with day-of-week labels (Mon, Tue, etc.) at the top. Each date cell is small and square. Color each cell based on the attendance status for that day:

- Green background for Present
- Red background for Absent  
- Yellow background for Half Day
- Blue background for Leave (approved leave)
- Neutral card background for days with no record yet
- Slightly dimmed neutral background for future dates

Inside each colored cell, show a single letter: P, A, H, or L. Future date cells and cells with no record show just the day number in neutral styling.

Below the calendar, show a one-line summary for the displayed month, for example: "May 2026 — 18 Present · 3 Absent · 1 Half Day · 2 Leave."

**Making the calendar interactive for Admin and Manager.** Any past date cell or today's cell is clickable for users with `CAN_MANAGE_STAFF_ATTENDANCE` permission. Clicking a cell opens a small popover anchored to that cell. The popover has exactly three large buttons: Present, Half Day, and Absent. There is no Leave button here — leave comes through the leave request flow, not through direct marking. If a date already has an approved leave, its cell shows blue L and is not clickable. Tapping any button saves immediately by calling the attendance UPSERT endpoint, closes the popover, and updates the cell color in real time. Future date cells are never clickable regardless of role.

Below the calendar, show a scrollable attendance log table with columns: Date, Status, Marked By, and Note. Sort it newest first. This is read-only — corrections happen by clicking the calendar cell above. The table shows all historical records going back to the staff member's join date or three years, whichever is shorter.

---

## Change 4 — Attendance pill on the staff list row

In the Staff tab, each staff row needs a small attendance status pill on the right side, placed to the left of the deactivate icon. The pill shows today's attendance status for that person:

- Grey pill with a dash — not marked yet
- Green pill with "P" — Present
- Yellow pill with "H" — Half Day
- Red pill with "A" — Absent
- Blue pill with "L" — Leave (approved leave)

The pill is visible to all roles but is only interactive (clickable) for users with `CAN_MANAGE_STAFF_ATTENDANCE` permission — Admin and Manager.

When an Admin or Manager clicks a pill, a small popover opens with three large tap-friendly buttons: Present, Half Day, Absent. No Leave option here, for the same reason as above. Tapping a button immediately calls `POST /api/attendance` for that user with today's date and the selected status. On success, update the pill color without any page reload. If the status is already marked and the admin clicks again, the popover opens with the current status visible so they know what they are changing.

If a staff member has an approved leave for today, their pill shows blue L and clicking it does nothing. Show a non-interactive tooltip on hover: "Leave approved for today."

This pill is the primary tool for daily attendance marking. The admin can go down the list in the morning and mark everyone in under a minute.

---

## Change 5 — Attendance section in the staff member's own Profile modal

The logged-in staff member's own Profile modal (the one accessible from the sidebar bottom or the avatar) needs two new additions.

First, an Attendance history section. Show a monthly calendar with the same visual style as the admin view — color-coded cells, month navigator, and the one-line summary. For the staff member viewing their own data, the calendar is entirely read-only — no cells are clickable. They can navigate back through their history but cannot mark anything. Below the calendar, show their full attendance log table in read-only format.

Second, a Leave Request section. At the top, show a simple form: a date picker that only allows today or future dates (past dates are greyed out and not selectable), a toggle or radio for Full Day or Half Day, an optional reason text area, and a Submit button. On submit, call `POST /api/leave-requests`. On success, show a toast "Leave request submitted. Awaiting approval." and refresh the list below.

Below the form, show all their leave requests sorted newest first — date, type badge, status badge, and reason if provided. For Approved and Rejected requests, also show who reviewed it and when. Paginate at ten per page with simple Previous and Next buttons.

These two sections can be added as new clearly-labelled sections inside the existing Profile modal, below the existing content. Do not restructure the existing Basic Details and Account Details content — just append these sections below them.

---

## Change 6 — Move the Issue a Warning panel to the bottom of the Staff tab

The "Issue a Warning" card currently sits at the top of the Staff and Role Management section, above everything else. Move it to the very bottom of the Staff tab content, below the staff list. It should be the last thing on the page when scrolled down. The design and functionality stay exactly the same — just the position changes.

---

## API changes needed for the attendance pill

The attendance pill needs to know today's status for every staff member shown in the list. To avoid making one API call per staff member on page load, update the `GET /api/staff` endpoint to include a `today_attendance` field in each staff object in the response. This field is either null (no record today) or an object with `{ status, marked_by }`. Compute this by doing a left join on the attendance table for today's date (using the outlet timezone) when fetching the staff list. This means one query returns everything needed to render all the pills at once.

For the outlet timezone, read it from `outlet_config.timezone` using the same pattern already used elsewhere in the codebase. Use a timezone-aware date comparison when computing "today" — do not use UTC directly.

---

## What the experience should feel like after these changes

The manager opens Restaurant Settings and goes to the Staff tab. They see the staff list with a pill for each person. It is 9am. All pills are grey. They go down the list, tapping each pill, selecting Present for everyone. Takes about 30 seconds. One person is on half day — they tap their pill and select Half Day instead. Done.

Later, one staff member requests a half day leave for next Friday from their own profile. The manager gets a notification. They open the staff member's detail modal, scroll to the Leave Requests section, and approve it. The attendance for that Friday is automatically set to Leave.

At the end of the month, the manager opens a staff member's modal to check their attendance. They scroll through the calendar, see a day that was incorrectly marked Absent when the person was actually Present. They click that cell, tap Present, and it is corrected immediately.

The staff member opens their own profile and sees their full attendance history going back to when they joined. They can see exactly which days were Present, Absent, Half Day, or Leave. They submit a leave request for an upcoming holiday.

---

## Things that must not break

Everything Sprint 23 already built — the warnings system, the leave request endpoints, the Manager role and its permissions, the permission flags, the salary unlock verify flow — all of it stays working. We are only changing the UI layout and adding the attendance pill plus the calendar interaction. The underlying API endpoints for attendance that Sprint 23 built should work as-is. If any endpoint needs minor changes (like the `today_attendance` addition to the staff list response), make those as targeted additions only.

Do not touch billing, receipts, orders, stock, analytics, infrastructure, or branch management. This revision is scoped entirely to the Staff Management UI and the attendance experience.