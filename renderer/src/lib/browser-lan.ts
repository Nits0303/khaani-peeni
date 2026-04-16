import { SERVER_IP_STORAGE_KEY, SERVER_PORT } from "@shared/constants";

export const isElectronClient = (): boolean =>
  typeof window !== "undefined" && Boolean(window.electronAPI?.getOrCreateDeviceId);

/**
 * Sprint 18 — If a cached LAN server host is stored, probe it before staying on a dead origin.
 * Returns true if `location.replace` was invoked (navigation in progress).
 */
export const tryLanCacheRedirect = async (): Promise<boolean> => {
  if (typeof window === "undefined" || isElectronClient()) {
    return false;
  }
  const raw = localStorage.getItem(SERVER_IP_STORAGE_KEY)?.trim();
  if (!raw) {
    return false;
  }
  const base = raw.startsWith("http") ? raw.replace(/\/$/, "") : `http://${raw}:${SERVER_PORT}`;
  let origin: string;
  try {
    origin = new URL(base).origin;
  } catch {
    return false;
  }
  if (window.location.origin === origin) {
    return false;
  }
  try {
    const r = await fetch(`${origin}/api/setup/status`);
    if (r.ok) {
      localStorage.setItem(SERVER_IP_STORAGE_KEY, new URL(origin).hostname);
      window.location.replace(`${origin}/`);
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
};

export const rememberLanServerHost = (hostOrUrl: string): void => {
  const s = hostOrUrl.trim();
  if (!s) {
    return;
  }
  try {
    const host = s.startsWith("http") ? new URL(s).hostname : s.replace(/^\/+/, "");
    localStorage.setItem(SERVER_IP_STORAGE_KEY, host);
  } catch {
    localStorage.setItem(SERVER_IP_STORAGE_KEY, s);
  }
};
