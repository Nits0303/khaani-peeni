import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { apiGet } from "@renderer/lib/api";
import { cn } from "@renderer/lib/utils";
import { useAuthStore } from "@renderer/stores/auth-store";

const SUB_LINKS = [
  { to: "/settings/system", label: "System Configuration", badgeKey: "system" as const },
  { to: "/settings/business", label: "Business Configuration", badgeKey: null },
  { to: "/settings/tables", label: "Table Management", badgeKey: null },
  { to: "/settings/staff", label: "Staff and Role Management", badgeKey: null },
  { to: "/settings/billing", label: "Billing Preferences", badgeKey: null },
  { to: "/settings/audit", label: "Audit and Activity Logs", badgeKey: null },
  { to: "/settings/notices", label: "Notices", badgeKey: null },
  { to: "/settings/custom-fields", label: "Custom Fields", badgeKey: null },
] as const;

export const RestaurantSettingsLayout = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const canConfigure = useAuthStore((s) => s.permissions.includes("CAN_CONFIGURE_SETTINGS"));
  const canSettings = useAuthStore((s) => s.permissions.includes("ACCESS_SETTINGS"));
  const [pendingConflicts, setPendingConflicts] = useState(0);

  useEffect(() => {
    if (!token || !canConfigure || !canSettings) {
      return;
    }
    const load = async (): Promise<void> => {
      try {
        const st = await apiGet<{ pending_conflicts: number }>("/api/sync/status", token);
        setPendingConflicts(Number(st.pending_conflicts ?? 0));
      } catch {
        /* ignore */
      }
    };
    void load();
    const t = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(t);
  }, [token, canConfigure, canSettings]);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 gap-4">
      <nav className="sticky top-0 w-56 shrink-0 self-start rounded-xl border border-bg-modal bg-bg-card px-2 py-4 shadow-sm">
        <ul className="space-y-1">
          {SUB_LINKS.map((link) => (
            <li key={link.to}>
              <NavLink
                to={link.to}
                className={({ isActive }) =>
                  cn(
                    "flex items-center justify-between gap-2 rounded-md border-l-2 px-3 py-2.5 text-sm transition-colors",
                    isActive
                      ? "border-accent bg-bg-modal/50 text-fg-white"
                      : "border-transparent text-fg-muted hover:bg-bg-modal/30 hover:text-fg-white"
                  )
                }
              >
                <span>{link.label}</span>
                {link.badgeKey === "system" && pendingConflicts > 0 ? (
                  <span
                    className="min-w-[1.25rem] rounded-full bg-fg-red/90 px-1.5 text-center text-[10px] font-semibold text-white"
                    title="Unresolved sync conflicts"
                  >
                    {pendingConflicts > 9 ? "9+" : pendingConflicts}
                  </span>
                ) : null}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain bg-bg-page p-6">
        <Outlet />
      </div>
    </div>
  );
};
