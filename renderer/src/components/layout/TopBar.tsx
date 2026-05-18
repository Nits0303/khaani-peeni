import {
  AlertOctagon,
  AlertTriangle,
  Bell,
  CalendarClock,
  GitMerge,
  Info,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Avatar, AvatarFallback } from "@renderer/components/ui/avatar";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { appRoutes } from "@renderer/routes/route-config";
import { apiGet } from "@renderer/lib/api";
import { formatRelativeTime } from "@renderer/lib/relative-time";
import type { NotificationType } from "@renderer/lib/notification-messages";
import { cn } from "@renderer/lib/utils";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useNotificationsStore } from "@renderer/stores/notifications-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useUIStore } from "@renderer/stores/ui-store";

const iconForType = (type: NotificationType): JSX.Element => {
  switch (type) {
    case "LOW_STOCK_ALERT":
    case "LOW_STOCK_ALERT_BATCH":
      return <AlertTriangle className="h-4 w-4 text-fg-yellow" />;
    case "WARNING_ISSUED":
      return <AlertTriangle className="h-4 w-4 text-fg-red" />;
    case "WASTAGE_LOGGED":
      return <Trash2 className="h-4 w-4 text-fg-muted" />;
    case "KOT_FAILURE":
      return <XCircle className="h-4 w-4 text-fg-red" />;
    case "STOCK_INCONSISTENCY":
      return <AlertOctagon className="h-4 w-4 text-fg-red" />;
    case "SYNC_CONFLICT":
      return <GitMerge className="h-4 w-4 text-fg-blue" />;
    case "LEAVE_REQUESTED":
      return <CalendarClock className="h-4 w-4 text-fg-yellow" />;
    case "GENERAL":
    case "CANCELLATION_STOCK_REVERSAL":
      return <Info className="h-4 w-4 text-fg-blue" />;
    default:
      return <Info className="h-4 w-4 text-fg-blue" />;
  }
};

type ConnectivityPayload = {
  mode: "ONLINE" | "OFFLINE";
  last_check_at: string | null;
  unprocessed_sync_events: number;
};

export const TopBar = (): JSX.Element => {
  const location = useLocation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);
  const shopName = useSettingsStore((s) => s.outlet.shopName);
  const notifications = useNotificationsStore((s) => s.notifications);
  const markAsRead = useNotificationsStore((s) => s.markAsRead);
  const markAllAsRead = useNotificationsStore((s) => s.markAllAsRead);
  const addToast = useUIStore((s) => s.addToast);

  const [connectivity, setConnectivity] = useState<ConnectivityPayload | null>(null);
  const prevModeRef = useRef<string | null>(null);

  const unread = useMemo(() => notifications.filter((n) => !n.isRead).length, [notifications]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!token) {
      setConnectivity(null);
      prevModeRef.current = null;
      return;
    }
    const load = async (): Promise<void> => {
      try {
        const d = await apiGet<ConnectivityPayload>("/api/system/connectivity", token);
        setConnectivity(d);
        const prev = prevModeRef.current;
        if (prev !== null && prev !== d.mode) {
          if (d.mode === "OFFLINE") {
            addToast(
              "warning",
              "Internet connection lost. khaani-peeni is running on local network only. All operations continue normally.",
              { durationMs: 5000 }
            );
          } else {
            addToast("success", "Internet connection restored.", { durationMs: 3000 });
          }
        }
        prevModeRef.current = d.mode;
      } catch {
        /* ignore */
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(id);
  }, [token, addToast]);

  useEffect(() => {
    if (!panelOpen) {
      return;
    }
    const onDown = (e: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setPanelOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [panelOpen]);

  const currentRouteLabel = useMemo(() => {
    if (location.pathname === "/profile") {
      return "Profile";
    }
    if (location.pathname.startsWith("/settings")) {
      return "Restaurant Settings";
    }
    return appRoutes.find((route) => route.path === location.pathname)?.label ?? "Dashboard";
  }, [location.pathname]);

  const initial =
    user?.name?.trim().length && user.name.trim()[0] ? user.name.trim()[0]!.toUpperCase() : "?";

  const badgeLabel = unread >= 10 ? "9+" : String(unread);

  const visibleList = expanded ? notifications : notifications.slice(0, 10);

  const showOutletInHeader = location.pathname.startsWith("/settings") && Boolean(shopName?.trim());

  const connDot =
    token && connectivity ? (
      <span
        className="inline-flex items-center gap-1.5 rounded-full border border-bg-modal bg-bg-modal/40 px-2 py-1 text-xs text-fg-muted"
        title={
          connectivity.mode === "ONLINE"
            ? "Online — connected to internet."
            : "Offline — running on local network only. All operations continue normally."
        }
      >
        <span
          className={cn(
            "h-2 w-2 shrink-0 rounded-full",
            connectivity.mode === "ONLINE" ? "bg-fg-green" : "bg-fg-yellow",
            connectivity.mode === "ONLINE" && connectivity.unprocessed_sync_events > 0 && "ring-2 ring-fg-yellow/80"
          )}
          aria-hidden
        />
        <span className="hidden sm:inline">{connectivity.mode === "ONLINE" ? "Online" : "Offline"}</span>
      </span>
    ) : null;

  const actions = (
    <div className="flex shrink-0 items-center gap-3">
      {connDot}
      <div className="relative" ref={wrapRef}>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="relative"
          aria-label="Notifications"
          aria-expanded={panelOpen}
          onClick={() => setPanelOpen((o) => !o)}
        >
          <Bell className="h-5 w-5" />
          {unread > 0 ? (
            <Badge className="absolute -right-2 -top-1 h-5 min-w-5 rounded-full border-0 bg-accent px-1 text-[10px] text-fg-white">
              {badgeLabel}
            </Badge>
          ) : null}
        </Button>
        {panelOpen ? (
          <div
            className={cn(
              "absolute right-0 z-[100] mt-2 flex w-[380px] flex-col overflow-hidden rounded-lg border border-bg-modal bg-bg-card shadow-xl",
              expanded ? "max-h-[min(80vh,640px)]" : "max-h-[480px]"
            )}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-bg-modal px-3 py-2">
              <span className="text-sm font-bold text-fg-white">Notifications</span>
              {notifications.length > 0 ? (
                <button
                  type="button"
                  className="text-xs font-medium text-accent hover:underline"
                  onClick={() => markAllAsRead()}
                >
                  Mark all as read
                </button>
              ) : null}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {notifications.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-fg-muted">
                  <Bell className="h-8 w-8 opacity-50" />
                  <p className="text-sm">No notifications yet</p>
                </div>
              ) : (
                <ul className="divide-y divide-bg-modal">
                  {visibleList.map((n) => (
                    <li key={n.id}>
                      <button
                        type="button"
                        className={cn(
                          "flex w-full gap-3 px-3 py-2.5 text-left transition-colors hover:bg-bg-modal/50",
                          "bg-bg-card",
                          !n.isRead && "border-l-2 border-l-accent"
                        )}
                        onClick={() => {
                          markAsRead(n.id);
                          setPanelOpen(false);
                          navigate(n.route);
                        }}
                      >
                        <span className="mt-0.5 shrink-0">{iconForType(n.type)}</span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-fg-white">{n.message}</p>
                          <p className="mt-0.5 text-xs text-fg-muted">{formatRelativeTime(n.createdAt)}</p>
                        </div>
                        {!n.isRead ? (
                          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden />
                        ) : (
                          <span className="w-2 shrink-0" aria-hidden />
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {notifications.length > 10 ? (
              <div className="shrink-0 border-t border-bg-modal px-3 py-2 text-center">
                <button
                  type="button"
                  className="text-xs font-medium text-accent hover:underline"
                  onClick={() => setExpanded((e) => !e)}
                >
                  {expanded ? "Show less" : "View all"}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        className="rounded-full border-0 bg-transparent p-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-card"
        aria-label="Open profile"
        onClick={() => navigate("/profile")}
      >
        <Avatar className="h-9 w-9 border border-bg-modal">
          <AvatarFallback className="bg-bg-modal text-sm font-medium text-fg-white">{initial}</AvatarFallback>
        </Avatar>
      </button>
    </div>
  );

  return (
    <header className="flex h-14 shrink-0 items-center border-b border-bg-modal bg-bg-card px-4">
      {showOutletInHeader ? (
        <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 sm:gap-4">
          <h2 className="min-w-0 truncate justify-self-start text-xl font-semibold text-fg-yellow">
            {currentRouteLabel}
          </h2>
          <p
            className="max-w-[min(38vw,20rem)] min-w-0 shrink truncate text-center text-sm font-medium text-fg-white sm:max-w-[min(42vw,24rem)]"
            title={shopName ?? undefined}
          >
            {shopName}
          </p>
          <div className="min-w-0 justify-self-end">{actions}</div>
        </div>
      ) : (
        <>
          <h2 className="min-w-0 flex-1 truncate pr-4 text-xl font-semibold text-fg-yellow">{currentRouteLabel}</h2>
          {actions}
        </>
      )}
    </header>
  );
};
