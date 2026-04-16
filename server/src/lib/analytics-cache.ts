type Entry = { payload: unknown; computedAtMs: number };

const store = new Map<string, Entry>();

export const ANALYTICS_CACHE_TTL_MS = 60 * 60 * 1000;

export const invalidateAnalyticsCache = (): void => {
  store.clear();
};

export const analyticsCacheGet = (key: string): Entry | undefined => store.get(key);

export const analyticsCacheSet = (key: string, payload: unknown, computedAtMs: number): void => {
  store.set(key, { payload, computedAtMs });
};
