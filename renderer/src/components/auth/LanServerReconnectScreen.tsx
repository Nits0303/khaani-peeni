import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { rememberLanServerHost } from "@renderer/lib/browser-lan";
import { SERVER_PORT } from "@shared/constants";

export const LanServerReconnectScreen = (): JSX.Element => {
  const [host, setHost] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const connect = (): void => {
    const h = host.trim();
    if (!h) {
      setErr("Enter the server IP address or hostname.");
      return;
    }
    setErr(null);
    rememberLanServerHost(h);
    const base = h.startsWith("http") ? h.replace(/\/$/, "") : `http://${h}:${SERVER_PORT}`;
    window.location.replace(`${base}/`);
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-bg-page px-4 text-fg-white">
      <div className="w-full max-w-md rounded-xl border border-bg-modal bg-bg-card p-8 shadow-lg">
        <h1 className="text-xl font-semibold text-fg-yellow">Connect to khaani-peeni server</h1>
        <p className="mt-2 text-sm text-fg-muted">
          This page could not reach the POS API. Enter the IP address of the machine running khaani-peeni (same Wi‑Fi
          as this device). The address is shown under Restaurant Settings → System Configuration → LAN access on the
          server.
        </p>
        <div className="mt-6 space-y-2">
          <Label htmlFor="lan-host">Server IP or hostname</Label>
          <Input
            id="lan-host"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            placeholder={`e.g. 192.168.1.50 (port ${SERVER_PORT})`}
            autoComplete="off"
          />
        </div>
        {err ? <p className="mt-2 text-sm text-fg-red">{err}</p> : null}
        <Button type="button" className="mt-6 w-full" onClick={connect}>
          Open POS
        </Button>
      </div>
    </div>
  );
};
