const CHECK_INTERVAL_MS = 30_000;
const FETCH_TIMEOUT_MS = 3000;

const URLS = ["https://dns.google/resolve?name=google.com&type=A", "https://one.one.one.one/"];

export type ConnectivityMode = "ONLINE" | "OFFLINE";

let mode: ConnectivityMode = "ONLINE";
let lastCheckAt: string | null = null;

export const getConnectivitySnapshot = (): { mode: ConnectivityMode; last_check_at: string | null } => ({
  mode,
  last_check_at: lastCheckAt,
});

const fetchWithTimeout = async (url: string): Promise<boolean> => {
  try {
    const AS = AbortSignal as unknown as { timeout?: (n: number) => AbortSignal };
    const signal = typeof AS.timeout === "function" ? AS.timeout(FETCH_TIMEOUT_MS) : undefined;
    const res = await fetch(url, { method: "GET", signal });
    return res.ok;
  } catch {
    return false;
  }
};

export const runConnectivityCheckOnce = async (): Promise<{ previous: ConnectivityMode; current: ConnectivityMode }> => {
  lastCheckAt = new Date().toISOString();
  const previous = mode;
  let ok = false;
  for (const u of URLS) {
    if (await fetchWithTimeout(u)) {
      ok = true;
      break;
    }
  }
  mode = ok ? "ONLINE" : "OFFLINE";
  return { previous, current: mode };
};

export const startConnectivityWatcher = (
  onTransition?: (from: ConnectivityMode, to: ConnectivityMode) => void
): void => {
  void runConnectivityCheckOnce().then(({ previous, current }) => {
    if (onTransition && previous !== current) {
      onTransition(previous, current);
    }
  });
  setInterval(() => {
    void runConnectivityCheckOnce().then(({ previous, current }) => {
      if (onTransition && previous !== current) {
        onTransition(previous, current);
      }
    });
  }, CHECK_INTERVAL_MS);
};
