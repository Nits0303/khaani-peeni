import { DEVICE_ID_STORAGE_KEY } from "@shared/constants";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let cache: string | null = null;
let inflight: Promise<string> | null = null;

const readLs = (): string | null => {
  try {
    const v = localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim() ?? "";
    return UUID_RE.test(v) ? v : null;
  } catch {
    return null;
  }
};

const writeLs = (id: string): void => {
  try {
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
  } catch {
    /* private mode / quota */
  }
};

/** Use after `ensureDeviceId()` (or any API call, which awaits it). */
export const getDeviceIdSync = (): string => {
  if (cache && UUID_RE.test(cache)) {
    return cache;
  }
  const ls = readLs();
  if (ls) {
    cache = ls;
    return ls;
  }
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
  cache = id;
  writeLs(id);
  return id;
};

async function resolveDeviceId(): Promise<string> {
  const ls = readLs();
  if (ls) {
    cache = ls;
    return ls;
  }
  const electron = typeof window !== "undefined" ? window.electronAPI : undefined;
  if (electron?.getOrCreateDeviceId) {
    try {
      const id = await electron.getOrCreateDeviceId();
      if (typeof id === "string" && UUID_RE.test(id.trim())) {
        const trimmed = id.trim();
        cache = trimmed;
        writeLs(trimmed);
        return trimmed;
      }
    } catch {
      /* fall through */
    }
  }
  const fallback =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
  cache = fallback;
  writeLs(fallback);
  return fallback;
}

/** Idempotent; call from bootstrap before any `fetch` to `/api`. */
export const ensureDeviceId = (): Promise<string> => {
  if (cache && UUID_RE.test(cache)) {
    return Promise.resolve(cache);
  }
  const ls = readLs();
  if (ls) {
    cache = ls;
    return Promise.resolve(ls);
  }
  if (!inflight) {
    inflight = resolveDeviceId().finally(() => {
      inflight = null;
    });
  }
  return inflight;
};
