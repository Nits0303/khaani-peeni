import { AUTH_TOKEN_STORAGE_KEY } from "@shared/constants";
import { ensureDeviceId, getDeviceIdSync } from "@renderer/lib/device-id";
import { getIsolatedRecording } from "@renderer/lib/isolated-sync-buffer";
import { recordIsolatedMutationFromApi } from "@renderer/lib/isolated-sync-map";

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Prefer server/network message for toasts; use fallback for unknown errors. */
export const getApiErrorMessage = (error: unknown, fallback: string): string =>
  error instanceof ApiError
    ? error.code === "NETWORK_ERROR"
      ? "Connection error. Please check your network and try again."
      : error.message
    : fallback;

interface ApiSuccess<T> {
  success: true;
  data: T;
}

interface ApiFailure {
  success: false;
  error: { code: string; message: string };
}

type ApiEnvelope<T> = ApiSuccess<T> | ApiFailure;

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

function createTimeoutSignal(ms: number): AbortSignal {
  const AS = AbortSignal as unknown as { timeout?: (n: number) => AbortSignal };
  if (typeof AS.timeout === "function") {
    return AS.timeout(ms);
  }
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

function mergeAbortSignals(a: AbortSignal, b: AbortSignal): AbortSignal {
  const AS = AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal };
  if (typeof AS.any === "function") {
    return AS.any([a, b]);
  }
  const c = new AbortController();
  const forward = (): void => c.abort();
  if (a.aborted || b.aborted) {
    c.abort();
    return c.signal;
  }
  a.addEventListener("abort", forward);
  b.addEventListener("abort", forward);
  return c.signal;
}

const parseJson = async <T>(res: Response): Promise<ApiEnvelope<T>> => {
  const text = await res.text();
  if (!text.trim()) {
    throw new ApiError("SERVER_ERROR", "Something went wrong. Please try again.");
  }
  try {
    return JSON.parse(text) as ApiEnvelope<T>;
  } catch {
    throw new ApiError("SERVER_ERROR", "Something went wrong. Please try again.");
  }
};

export const apiRequest = async <T>(
  path: string,
  options: RequestInit & { token?: string | null } = {}
): Promise<T> => {
  await ensureDeviceId();
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json");
  headers.set("X-Device-ID", getDeviceIdSync());
  const token = options.token ?? localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const { token: _t, signal: userSignal, ...rest } = options;
  const timeoutSignal = createTimeoutSignal(DEFAULT_REQUEST_TIMEOUT_MS);
  const signal = userSignal ? mergeAbortSignals(userSignal, timeoutSignal) : timeoutSignal;
  let res: Response;
  try {
    res = await fetch(path, { ...rest, headers, signal });
  } catch (e: unknown) {
    const name = e && typeof e === "object" && "name" in e ? String((e as { name: unknown }).name) : "";
    if (name === "AbortError") {
      throw new ApiError("REQUEST_TIMEOUT", "Request timed out. Please try again.");
    }
    throw new ApiError(
      "NETWORK_ERROR",
      "Connection error. Please check your network and try again."
    );
  }
  const body = await parseJson<T>(res);
  if (!("success" in body) || typeof body.success !== "boolean") {
    throw new ApiError("SERVER_ERROR", "Something went wrong. Please try again.");
  }
  if (!body.success) {
    const err = body as ApiFailure;
    throw new ApiError(
      err.error?.code ?? "SERVER_ERROR",
      err.error?.message ?? "Something went wrong. Please try again."
    );
  }
  const method = String(options.method ?? "GET").toUpperCase();
  if (typeof window !== "undefined" && ["POST", "PUT", "PATCH"].includes(method) && getIsolatedRecording()) {
    try {
      const pathname = new URL(path, window.location.origin).pathname;
      recordIsolatedMutationFromApi(pathname, method, body.data);
    } catch {
      /* ignore */
    }
  }
  return body.data;
};

export const apiGet = <T>(path: string, token?: string | null): Promise<T> =>
  apiRequest<T>(path, { method: "GET", token });

export const apiPost = <T>(path: string, json: unknown, token?: string | null): Promise<T> =>
  apiRequest<T>(path, { method: "POST", body: JSON.stringify(json), token });

export const apiPut = <T>(path: string, json: unknown, token?: string | null): Promise<T> =>
  apiRequest<T>(path, { method: "PUT", body: JSON.stringify(json), token });

export const apiPatch = <T>(path: string, json: unknown, token?: string | null): Promise<T> =>
  apiRequest<T>(path, { method: "PATCH", body: JSON.stringify(json), token });

export const apiDelete = <T>(path: string, token?: string | null): Promise<T> =>
  apiRequest<T>(path, { method: "DELETE", token });

/** Multipart POST — do not set Content-Type; browser sets boundary. */
export const apiPostForm = async <T>(path: string, formData: FormData, token?: string | null): Promise<T> => {
  await ensureDeviceId();
  const headers = new Headers();
  headers.set("X-Device-ID", getDeviceIdSync());
  const t = token ?? localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  if (t) {
    headers.set("Authorization", `Bearer ${t}`);
  }
  const timeoutSignal = createTimeoutSignal(DEFAULT_REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers, body: formData, signal: timeoutSignal });
  } catch (e: unknown) {
    const name = e && typeof e === "object" && "name" in e ? String((e as { name: unknown }).name) : "";
    if (name === "AbortError") {
      throw new ApiError("REQUEST_TIMEOUT", "Request timed out. Please try again.");
    }
    throw new ApiError(
      "NETWORK_ERROR",
      "Connection error. Please check your network and try again."
    );
  }
  const body = await parseJson<T>(res);
  if (!("success" in body) || typeof body.success !== "boolean") {
    throw new ApiError("SERVER_ERROR", "Something went wrong. Please try again.");
  }
  if (!body.success) {
    const err = body as ApiFailure;
    throw new ApiError(
      err.error?.code ?? "SERVER_ERROR",
      err.error?.message ?? "Something went wrong. Please try again."
    );
  }
  return body.data;
};
