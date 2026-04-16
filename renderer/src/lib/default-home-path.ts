import { appRoutes } from "@renderer/routes/route-config";

/** Used after login when the user cannot use the dashboard route (`/`). */
export const getDefaultAuthenticatedPath = (permissions: string[]): string => {
  if (permissions.includes("ACCESS_DASHBOARD")) {
    return "/";
  }
  for (const r of appRoutes) {
    if (r.path === "/") {
      continue;
    }
    if (r.anyOfPermissions?.length) {
      if (r.anyOfPermissions.some((p) => permissions.includes(p))) {
        return r.path;
      }
    } else if (r.permission && permissions.includes(r.permission)) {
      return r.path;
    }
  }
  return "/orders";
};
