import { useEffect } from "react";
import { Outlet } from "react-router-dom";
import { useLssConnectionStore } from "@renderer/stores/lss-connection-store";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useUIStore } from "@renderer/stores/ui-store";
import { apiGet } from "@renderer/lib/api";
import { getLastSeenWarningId } from "@renderer/lib/warnings-seen";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";

interface WarningSummaryRow {
  id: number;
}

export const AppShell = (): JSX.Element => {
  const lostServer = useLssConnectionStore((s) => s.showLostServerBanner);
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const setHasUnseenWarnings = useUIStore((s) => s.setHasUnseenWarnings);

  // On app shell mount (and whenever the signed-in user changes) check whether
  // there are any warnings on record for the current user that are newer than
  // the highest id they've already acknowledged. This bootstraps the red
  // border state across full app restarts. Admin accounts never receive
  // warnings, so we skip the request entirely for them.
  useEffect(() => {
    if (!token || !user) {
      setHasUnseenWarnings(false);
      return;
    }
    if (user.roleName === "Admin") {
      setHasUnseenWarnings(false);
      return;
    }
    let cancelled = false;
    void apiGet<WarningSummaryRow[]>(`/api/warnings`, token)
      .then((rows) => {
        if (cancelled) return;
        const list = Array.isArray(rows) ? rows : [];
        const maxId = list.reduce((acc, r) => (typeof r.id === "number" && r.id > acc ? r.id : acc), 0);
        const lastSeen = getLastSeenWarningId(user.id);
        setHasUnseenWarnings(maxId > lastSeen);
      })
      .catch(() => {
        if (!cancelled) {
          setHasUnseenWarnings(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, user, setHasUnseenWarnings]);

  return (
    <div className="flex h-screen min-h-0 overflow-hidden bg-bg-page text-fg-white">
      <Sidebar />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {lostServer ? (
          <div
            className="shrink-0 border-b border-fg-yellow/40 bg-fg-yellow/25 px-4 py-2 text-center text-sm font-medium text-fg-white"
            role="status"
          >
            Lost connection to the khaani-peeni server. Working in isolated mode. Your actions are being saved locally.
          </div>
        ) : null}
        <TopBar />
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
};
