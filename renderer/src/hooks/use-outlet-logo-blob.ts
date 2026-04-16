import { useEffect, useState } from "react";

/**
 * Fetches `/api/profile/logo` with Bearer auth and exposes a temporary object URL.
 * Revokes the blob URL on unmount or when dependencies change.
 */
export const useOutletLogoBlobUrl = (hasLogo: boolean, token: string | null): string | null => {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!token || !hasLogo) {
      setUrl(null);
      return;
    }
    const ac = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/profile/logo", {
          headers: { Authorization: `Bearer ${token}` },
          signal: ac.signal,
        });
        if (ac.signal.aborted) {
          return;
        }
        if (!res.ok) {
          setUrl(null);
          return;
        }
        const blob = await res.blob();
        if (ac.signal.aborted) {
          return;
        }
        const u = URL.createObjectURL(blob);
        if (ac.signal.aborted) {
          URL.revokeObjectURL(u);
          return;
        }
        setUrl(u);
      } catch (e: unknown) {
        if (e && typeof e === "object" && "name" in e && (e as { name: string }).name === "AbortError") {
          return;
        }
        if (!ac.signal.aborted) {
          setUrl(null);
        }
      }
    })();
    return () => {
      ac.abort();
      setUrl((prev) => {
        if (prev) {
          URL.revokeObjectURL(prev);
        }
        return null;
      });
    };
  }, [hasLogo, token]);

  return url;
};
