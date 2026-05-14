import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const roles = sqliteTable(
  "roles",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    branchId: text("branch_id"),
    roleKey: text("role_key"),
    isDefault: integer("is_default").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    roleNameBranchUnique: uniqueIndex("roles_name_branch_unique").on(t.name, t.branchId),
  })
);

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  username: text("username").notNull(),
  branchId: text("branch_id"),
  isSuperAdmin: integer("is_super_admin").notNull().default(0),
  baseSalary: integer("base_salary").notNull().default(0),
  shift: text("shift"),
  passwordHash: text("password_hash").notNull(),
  roleId: integer("role_id")
    .notNull()
    .references(() => roles.id),
  isActive: integer("is_active").notNull().default(1),
  pin: text("pin"),
  /**
   * Sprint 28 — kitchen the staff member is assigned to. Only meaningful when the
   * user's role has role_key = 'KITCHEN_STAFF'. NULL for all other roles and for
   * Kitchen Staff users who have not yet been assigned a kitchen (their KITCHEN
   * tab shows an empty state until an admin assigns them).
   */
  kitchenId: integer("kitchen_id"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
}, (t) => ({
  usernameBranchUnique: uniqueIndex("users_username_branch_unique").on(t.username, t.branchId),
}));

export const rolePermissions = sqliteTable(
  "role_permissions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    roleId: integer("role_id")
      .notNull()
      .references(() => roles.id),
    branchId: text("branch_id"),
    permission: text("permission").notNull(),
    granted: integer("granted").notNull().default(1),
  },
  (table) => ({
    rolePermissionUnique: uniqueIndex("role_permissions_role_id_permission_unique").on(
      table.roleId,
      table.permission
    ),
  })
);

export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  tokenHash: text("token_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  deviceId: text("device_id"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const idxUsersUsername = index("idx_users_username").on(users.username);
