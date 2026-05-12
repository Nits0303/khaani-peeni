import type { ReactNode } from "react";
import { Navigate, Outlet } from "react-router-dom";
import { AccessDenied } from "./AccessDenied";
import { useAuthStore } from "@renderer/stores/auth-store";

/** Layout guard: requires authentication only. */
export const ProtectedRoute = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);

  if (!token) {
    return <Navigate to="/login" replace />;
  }

  return <Outlet />;
};

/** Per-page permission guard (wrap page content). */
export const ProtectedPage = ({
  permission,
  anyOfPermissions,
  authOnly,
  children,
}: {
  permission?: string;
  anyOfPermissions?: string[];
  /** Any authenticated user (e.g. Infrastructure canvas). */
  authOnly?: boolean;
  children: ReactNode;
}): JSX.Element => {
  const perms = useAuthStore((s) => s.permissions);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const branchId = useAuthStore((s) => s.branchId);
  const isGlobalMode = isSuperAdmin && branchId == null;
  const allowed = authOnly
    ? true
    : anyOfPermissions != null && anyOfPermissions.length > 0
      ? anyOfPermissions.some((p) => perms.includes(p))
      : Boolean(permission && perms.includes(permission));

  if (isGlobalMode && !permission?.includes("DASHBOARD") && permission !== "CAN_CONFIGURE_SETTINGS") {
    return <AccessDenied message="Select a branch to access this module." />;
  }

  if (!allowed) {
    return <AccessDenied />;
  }

  return <>{children}</>;
};
