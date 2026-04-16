import { Soup } from "lucide-react";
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
const NAV_ICON_CLASS = "size-5 shrink-0";
/** Click / focus target: identical for every nav entry (icon-only mode). */
const NAV_CELL_CLASS = "flex size-10 shrink-0 items-center justify-center";
/** One nav slot: fixed height; inner hit target is centered (icon-only + logo row). */
const NAV_ROW_CLASS = "flex h-12 w-full shrink-0 items-center justify-center";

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
  const posIconsOnly = useUIStore((s) => s.posMenuSidebarIconsOnly);

  const visibleRoutes = appRoutes.filter((route) => {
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
        posIconsOnly ? "w-16" : "w-72"
      )}
    >
      <div
        className={cn(
          "flex shrink-0 items-center border-b border-transparent",
          posIconsOnly ? NAV_ROW_CLASS : "gap-3 px-6 py-6"
        )}
      >
        {posIconsOnly ? (
          <div className={NAV_CELL_CLASS} aria-hidden>
            <Soup className={`${NAV_ICON_CLASS} text-accent`} strokeWidth={2} />
          </div>
        ) : (
          <>
            <Soup className="h-7 w-7 shrink-0 text-accent" strokeWidth={2} aria-hidden />
            <h1 className="text-2xl font-bold text-accent">khaani-peeni</h1>
          </>
        )}
      </div>

      <nav
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain",
          posIconsOnly ? "gap-1 py-2" : "gap-1 py-2 px-4"
        )}
      >
        {visibleRoutes.map((route) => {
          const Icon = route.icon;

          if (posIconsOnly) {
            return (
              <div key={route.path} className={NAV_ROW_CLASS}>
                <Tooltip>
                  <TooltipTrigger asChild>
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
                  </TooltipTrigger>
                  <TooltipContent side="right">{route.label}</TooltipContent>
                </Tooltip>
              </div>
            );
          }

          return (
            <div key={route.path} className="shrink-0">
              <NavLink
                to={route.path}
                end={route.path === "/"}
                className={({ isActive }) => {
                  const active = routeActive(route.path, isActive);
                  return cn(
                    "grid min-h-12 w-full grid-cols-[2.5rem_1fr] items-center gap-3 rounded-md border-l-4 border-transparent py-0 pl-2 pr-3 text-sm transition-[background-color,border-color,color] duration-150",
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
            </div>
          );
        })}
      </nav>

      <div className={cn("pb-4", posIconsOnly ? "px-0" : "px-4")}>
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
                      isActive && "bg-bg-modal/70 shadow-[inset_3px_0_0_0_var(--accent)]"
                    )
                  }
                >
                  <Avatar className="size-8 shrink-0 border border-bg-modal">
                    <AvatarFallback className="bg-accent text-xs font-semibold text-fg-white">{initial}</AvatarFallback>
                  </Avatar>
                </NavLink>
              </TooltipTrigger>
              <TooltipContent side="right">Profile</TooltipContent>
            </Tooltip>
          </div>
        ) : (
          <NavLink
            to="/profile"
            className={({ isActive }) =>
              cn(
                "block w-full rounded-lg bg-bg-modal/40 p-3 text-left transition-colors hover:bg-bg-modal/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                isActive && "ring-2 ring-accent/60 ring-offset-2 ring-offset-bg-card"
              )
            }
            aria-label="Open profile"
          >
            <div className="flex items-center gap-3">
              <Avatar className="h-10 w-10 shrink-0 border border-bg-modal">
                <AvatarFallback className="bg-accent text-sm font-semibold text-fg-white">{initial}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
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
