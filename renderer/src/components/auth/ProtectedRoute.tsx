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
  children,
}: {
  permission?: string;
  anyOfPermissions?: string[];
  children: ReactNode;
}): JSX.Element => {
  const perms = useAuthStore((s) => s.permissions);
  const allowed =
    anyOfPermissions != null && anyOfPermissions.length > 0
      ? anyOfPermissions.some((p) => perms.includes(p))
      : Boolean(permission && perms.includes(permission));

  if (!allowed) {
    return <AccessDenied />;
  }

  return <>{children}</>;
};
