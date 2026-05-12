import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { branches } from "./branches";
import { users } from "./auth";

export const attendance = sqliteTable(
  "attendance",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    date: text("date").notNull(),
    status: text("status").notNull(),
    markedBy: integer("marked_by")
      .notNull()
      .references(() => users.id),
    notes: text("notes"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    uniqueUserDate: uniqueIndex("attendance_user_date_unique").on(t.userId, t.date),
    idxAttendanceUserDate: index("idx_attendance_user_date").on(t.userId, t.date),
    idxAttendanceBranchDate: index("idx_attendance_branch_date").on(t.branchId, t.date),
  })
);

export const leaveRequests = sqliteTable(
  "leave_requests",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    date: text("date").notNull(),
    leaveType: text("leave_type").notNull(),
    status: text("status").notNull().default("PENDING"),
    reason: text("reason"),
    reviewedBy: integer("reviewed_by").references(() => users.id),
    reviewedAt: text("reviewed_at"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    uniqueUserDate: uniqueIndex("leave_requests_user_date_unique").on(t.userId, t.date),
    idxLeaveUserDate: index("idx_leave_user_date").on(t.userId, t.date),
    idxLeaveBranchStatus: index("idx_leave_branch_status").on(t.branchId, t.status),
  })
);

export const warnings = sqliteTable(
  "warnings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    message: text("message").notNull(),
    severity: text("severity").notNull(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxWarningsUser: index("idx_warnings_user").on(t.userId),
    idxWarningsBranch: index("idx_warnings_branch").on(t.branchId),
  })
);
