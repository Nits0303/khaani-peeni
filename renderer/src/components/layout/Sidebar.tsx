import { Building2, Soup } from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";
import { appRoutes } from "@renderer/routes/route-config";
import { Avatar, AvatarFallback } from "@renderer/components/ui/avatar";
import { Badge } from "@renderer/components/ui/badge";
import { Separator } from "@renderer/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useUIStore } from "@renderer/stores/ui-store";

/** Lucide icons: single size for every route icon (no per-icon sizing). */
const NAV_ICON_CLASS = "size-4 shrink-0";
/** Click / focus target: identical for every nav entry (icon-only mode). */
const NAV_CELL_CLASS = "flex size-9 shrink-0 items-center justify-center";
/** One nav slot: fixed height; inner hit target is centered (icon-only + logo row). */
const NAV_ROW_CLASS = "flex h-10 w-full shrink-0 items-center justify-center";

const roleBadgeClass = (roleName: string): string => {
  if (roleName === "Admin") {
    return "bg-accent text-fg-white";
  }
  if (roleName === "Cashier") {
    return "bg-fg-blue/20 text-fg-blue";
  }
  if (roleName === "Waiter") {
    return "bg-fg-green/20 text-fg-green";
  }
  if (roleName === "Kitchen Staff") {
    return "bg-fg-yellow/25 text-fg-yellow";
  }
  return "bg-bg-modal text-fg-muted";
};

export const Sidebar = (): JSX.Element => {
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const hasPermission = useAuthStore((s) => s.hasPermission);
  const branchName = useAuthStore((s) => s.branchName);
  const branchCode = useAuthStore((s) => s.branchCode);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const branchId = useAuthStore((s) => s.branchId);
  const posMenuIconsOnly = useUIStore((s) => s.posMenuSidebarIconsOnly);
  const hasUnseenWarnings = useUIStore((s) => s.hasUnseenWarnings);

  const isOrdersModulePath = location.pathname.startsWith("/orders");
  const isInfrastructurePath = location.pathname.startsWith("/infrastructure");
  /**
   * Orders and Infrastructure pages render a fixed-width canvas that breaks
   * visually if the sidebar is allowed to expand. Force icon-only mode and
   * hide the expand/collapse toggle entirely on those routes.
   */
  const moduleCanvasPath = isOrdersModulePath || isInfrastructurePath;
  const posIconsOnly = moduleCanvasPath ? true : posMenuIconsOnly;

  const isGlobalMode = isSuperAdmin && branchId == null;
  const isOperationalRoute = (path: string): boolean =>
    ["/orders", "/receipts", "/stock", "/analytics", "/menu", "/customers", "/infrastructure"].includes(path);

  // Waiter UI is intentionally minimal — only Orders is shown in the sidebar (Profile is rendered
  // separately at the bottom). Customers, Dashboard, and Infrastructure are hidden for them.
  const roleName = (user?.roleName ?? "").toLowerCase();
  const isWaiter = roleName === "waiter";
  const waiterAllowedPaths = new Set<string>(["/orders"]);

  // Per-role UI hide-list. We do this in the sidebar (instead of stripping the underlying
  // permission) so that backend access for shared permissions like ACCESS_ORDERS is unchanged —
  // we just don't surface the Customers nav entry for these roles.
  const roleHiddenPaths = (() => {
    if (roleName === "cashier" || roleName === "kitchen staff") {
      return new Set<string>(["/customers"]);
    }
    return new Set<string>();
  })();

  const visibleRoutes = appRoutes.filter((route) => {
    if (isWaiter) {
      return waiterAllowedPaths.has(route.path);
    }
    if (isGlobalMode) {
      return route.path === "/" || route.path === "/settings" || isOperationalRoute(route.path);
    }
    if (roleHiddenPaths.has(route.path)) {
      return false;
    }
    if (route.authOnly) {
      return true;
    }
    if (route.anyOfPermissions?.length) {
      return route.anyOfPermissions.some((p) => hasPermission(p));
    }
    return route.permission ? hasPermission(route.permission) : false;
  });

  const initial =
    user?.name?.trim().length && user.name.trim()[0] ? user.name.trim()[0]!.toUpperCase() : "?";

  const routeActive = (path: string, isActive: boolean): boolean =>
    path === "/settings" ? location.pathname.startsWith("/settings") : isActive;

  return (
    <aside
      className={cn(
        "relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-bg-card transition-[width] duration-200 ease-out",
        posIconsOnly ? "w-14" : "w-56"
      )}
    >
      <div
        className={cn(
          "flex shrink-0 items-center border-b border-transparent",
          posIconsOnly ? NAV_ROW_CLASS : "gap-2 px-4 py-4"
        )}
      >
        {posIconsOnly ? (
          <div className={NAV_CELL_CLASS} aria-hidden>
            <Soup className={`${NAV_ICON_CLASS} text-accent`} strokeWidth={2} />
          </div>
        ) : (
          <>
            <Soup className="h-6 w-6 shrink-0 text-accent" strokeWidth={2} aria-hidden />
            <h1 className="truncate text-xl font-bold text-accent">khaani-peeni</h1>
          </>
        )}
      </div>

      <nav
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain",
          posIconsOnly ? "gap-1 py-2" : "gap-1 px-3 py-2"
        )}
      >
        {visibleRoutes.map((route) => {
          const Icon = route.icon;

          if (posIconsOnly) {
            return (
              <div key={route.path} className={NAV_ROW_CLASS}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    {isGlobalMode && isOperationalRoute(route.path) ? (
                      <button
                        type="button"
                        className={cn(NAV_CELL_CLASS, "rounded-md border-0 text-fg-muted/50")}
                        aria-disabled
                      >
                        <Icon className={NAV_ICON_CLASS} strokeWidth={2} aria-hidden />
                      </button>
                    ) : (
                      <NavLink
                        to={route.path}
                        end={route.path === "/"}
                        title={route.label}
                        className={({ isActive }) => {
                          const active = routeActive(route.path, isActive);
                          return cn(
                            NAV_CELL_CLASS,
                            "rounded-md border-0 text-sm transition-[background-color,box-shadow,color] duration-150",
                            active
                              ? "bg-bg-modal/70 text-fg-white shadow-[inset_3px_0_0_0_var(--accent)]"
                              : "text-fg-muted hover:bg-bg-modal/40 hover:text-fg-white"
                          );
                        }}
                      >
                        <Icon className={NAV_ICON_CLASS} strokeWidth={2} aria-hidden />
                      </NavLink>
                    )}
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    {isGlobalMode && isOperationalRoute(route.path)
                      ? "Select a branch to access this module."
                      : route.label}
                  </TooltipContent>
                </Tooltip>
              </div>
            );
          }

          return (
            <div key={route.path} className="shrink-0">
              {isGlobalMode && isOperationalRoute(route.path) ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className="grid min-h-10 w-full grid-cols-[2.25rem_1fr] items-center gap-2 rounded-md border-l-4 border-transparent py-0 pl-1.5 pr-2.5 text-left text-sm text-fg-muted/60"
                      aria-disabled
                    >
                      <span className={NAV_CELL_CLASS}>
                        <Icon className={NAV_ICON_CLASS} strokeWidth={2} aria-hidden />
                      </span>
                      <span className="min-w-0 truncate font-medium">{route.label}</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right">Select a branch to access this module.</TooltipContent>
                </Tooltip>
              ) : (
                <NavLink
                  to={route.path}
                  end={route.path === "/"}
                  className={({ isActive }) => {
                    const active = routeActive(route.path, isActive);
                    return cn(
                      "grid min-h-10 w-full grid-cols-[2.25rem_1fr] items-center gap-2 rounded-md border-l-4 border-transparent py-0 pl-1.5 pr-2.5 text-sm transition-[background-color,border-color,color] duration-150",
                      active
                        ? "border-accent bg-bg-modal/60 text-fg-white"
                        : "text-fg-muted hover:bg-bg-modal/40 hover:text-fg-white"
                    );
                  }}
                >
                  <span className={NAV_CELL_CLASS}>
                    <Icon className={NAV_ICON_CLASS} strokeWidth={2} aria-hidden />
                  </span>
                  <span className="min-w-0 truncate font-medium">{route.label}</span>
                </NavLink>
              )}
            </div>
          );
        })}
      </nav>

      <div className={cn("pb-3", posIconsOnly ? "px-0" : "px-3")}>
        <Separator className={cn("bg-bg-modal", posIconsOnly ? "mb-2" : "mb-4")} />
        {posIconsOnly ? (
          <div className={NAV_ROW_CLASS}>
            <Tooltip>
              <TooltipTrigger asChild>
                <NavLink
                  to="/profile"
                  aria-label="Open profile"
                  className={({ isActive }) =>
                    cn(
                      NAV_CELL_CLASS,
                      "rounded-md bg-bg-modal/40 transition-[background-color,box-shadow,color] duration-150 hover:bg-bg-modal/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-0",
                      isActive && "bg-bg-modal/70 shadow-[inset_3px_0_0_0_var(--accent)]",
                      hasUnseenWarnings && "ring-2 ring-fg-red ring-offset-1 ring-offset-bg-card"
                    )
                  }
                >
                  <Avatar className="size-8 shrink-0 border border-bg-modal">
                    <AvatarFallback className="bg-accent text-xs font-semibold text-fg-white">{initial}</AvatarFallback>
                  </Avatar>
                </NavLink>
              </TooltipTrigger>
              <TooltipContent side="right">
                {hasUnseenWarnings ? "Profile — new warning" : "Profile"}
              </TooltipContent>
            </Tooltip>
          </div>
        ) : (
          <NavLink
            to="/profile"
            className={({ isActive }) =>
              cn(
                "block w-full rounded-lg bg-bg-modal/40 p-3 text-left transition-colors hover:bg-bg-modal/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                isActive && "ring-2 ring-accent/60 ring-offset-2 ring-offset-bg-card",
                hasUnseenWarnings && !isActive && "ring-2 ring-fg-red ring-offset-2 ring-offset-bg-card"
              )
            }
            aria-label="Open profile"
          >
            <div className="flex items-center gap-3">
              <Avatar className="h-10 w-10 shrink-0 border border-bg-modal">
                <AvatarFallback className="bg-accent text-sm font-semibold text-fg-white">{initial}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex items-center gap-1 text-[11px]">
                  <Building2 className="h-3 w-3 text-fg-white/80" />
                  {isGlobalMode ? (
                    <span className="text-fg-muted">Global View</span>
                  ) : (
                    <>
                      <span className="truncate text-fg-white">{branchName ?? "Unknown Branch"}</span>
                      {branchCode ? (
                        <span className="rounded bg-fg-blue/25 px-1.5 py-0.5 text-[10px] font-semibold text-fg-blue">
                          {branchCode}
                        </span>
                      ) : null}
                    </>
                  )}
                </div>
                <p className="truncate text-sm font-semibold text-fg-white">{user?.name ?? "—"}</p>
                <Badge className={cn("mt-1 text-[10px]", roleBadgeClass(user?.roleName ?? ""))}>
                  {user?.roleName ?? "—"}
                </Badge>
              </div>
            </div>
          </NavLink>
        )}
      </div>
    </aside>
  );
};
