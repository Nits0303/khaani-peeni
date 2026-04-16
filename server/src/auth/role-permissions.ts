import { and, eq } from "drizzle-orm";
import { getDb } from "../db";
import { rolePermissions } from "../db/schema";

export const getPermissionsForRole = (roleId: number): string[] => {
  const db = getDb();
  return db
    .select({ p: rolePermissions.permission })
    .from(rolePermissions)
    .where(and(eq(rolePermissions.roleId, roleId), eq(rolePermissions.granted, 1)))
    .all()
    .map((r) => r.p);
};
