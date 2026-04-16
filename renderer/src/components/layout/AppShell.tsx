import { Outlet } from "react-router-dom";
import { useLssConnectionStore } from "@renderer/stores/lss-connection-store";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";

export const AppShell = (): JSX.Element => {
  const lostServer = useLssConnectionStore((s) => s.showLostServerBanner);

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
