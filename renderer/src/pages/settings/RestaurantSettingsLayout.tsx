import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { apiGet } from "@renderer/lib/api";
import { cn } from "@renderer/lib/utils";
import { useAuthStore } from "@renderer/stores/auth-store";
import { Lock } from "lucide-react";

/**
 * `requires` is the set of permissions that should make the link visible (any-of). Empty array
 * means visible to everyone with `ACCESS_SETTINGS`. `superAdminOnly` and `attendanceOnly` are
 * preserved as separate flags because they have UI affordances beyond visibility (locked button
 * for super-admin sections, etc.).
 */
const SUB_LINKS: Array<{
  to: string;
  label: string;
  badgeKey: "system" | "pending_leave" | null;
  superAdminOnly?: boolean;
  attendanceOnly?: boolean;
  requires?: string[];
}> = [
  { to: "/settings/branches", label: "Branch Management", badgeKey: null, superAdminOnly: true },
  {
    to: "/settings/system",
    label: "System Configuration",
    badgeKey: "system" as const,
    requires: ["CAN_CONFIGURE_SETTINGS"],
  },
  {
    to: "/settings/business",
    label: "Business Configuration",
    badgeKey: null,
    requires: ["CAN_CONFIGURE_SETTINGS"],
  },
  {
    to: "/settings/tables",
    label: "Table Management",
    badgeKey: null,
    requires: ["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_TABLES"],
  },
  { to: "/settings/mark-attendance", label: "Mark Attendance", badgeKey: null, attendanceOnly: true },
  {
    to: "/settings/staff",
    label: "Staff and Role Management",
    badgeKey: null,
    requires: ["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_STAFF", "CAN_MANAGE_ROLES"],
  },
  {
    to: "/settings/billing",
    label: "Billing Preferences",
    badgeKey: null,
    requires: ["CAN_CONFIGURE_SETTINGS"],
  },
  {
    to: "/settings/loyalty",
    label: "Loyalty Programme",
    badgeKey: null,
    requires: ["CAN_CONFIGURE_SETTINGS"],
  },
  {
    to: "/settings/promo-rules",
    label: "Promo Rules",
    badgeKey: null,
    requires: ["CAN_CONFIGURE_SETTINGS"],
  },
  {
    to: "/settings/audit",
    label: "Audit and Activity Logs",
    badgeKey: null,
    requires: ["CAN_CONFIGURE_SETTINGS", "CAN_VIEW_AUDIT_LOGS"],
  },
  {
    to: "/settings/notifications",
    label: "Notifications",
    badgeKey: null,
    requires: ["CAN_CONFIGURE_SETTINGS"],
  },
  {
    to: "/settings/notices",
    label: "Notices",
    badgeKey: null,
    requires: ["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_NOTICES"],
  },
] as const;

export const RestaurantSettingsLayout = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const permissions = useAuthStore((s) => s.permissions);
  const canConfigure = permissions.includes("CAN_CONFIGURE_SETTINGS");
  const canSettings = permissions.includes("ACCESS_SETTINGS");
  const canManageAttendance = permissions.includes("CAN_MANAGE_STAFF_ATTENDANCE");
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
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
      <nav className="sticky top-0 w-56 shrink-0 self-start rounded-xl border border-bg-modal bg-bg-card px-2 py-4">
        <ul className="space-y-1">
          {SUB_LINKS.map((link) => {
            const hasAnyOfRequires = !link.requires || link.requires.some((p) => permissions.includes(p));
            const hidden =
              (link.attendanceOnly && !canManageAttendance) ||
              (!link.superAdminOnly && !hasAnyOfRequires);
            if (hidden) return null;
            return (
            <li key={link.to}>
              {link.superAdminOnly && !isSuperAdmin ? (
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-2 rounded-md border-l-2 border-transparent px-3 py-2.5 text-left text-sm text-fg-muted/70"
                  title="This section is only accessible to the system administrator."
                >
                  <span>{link.label}</span>
                  <Lock className="h-3 w-3" />
                </button>
              ) : (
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
              )}
            </li>
            );
          })}
        </ul>
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain bg-bg-page p-6">
        <Outlet />
      </div>
    </div>
  );
};
