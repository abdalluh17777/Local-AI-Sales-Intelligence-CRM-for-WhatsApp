// Thin fetch wrapper for the FastAPI backend (same origin; Vite proxies /api in development).
//  - JSON in and out, cookies always sent (session cookie is HttpOnly, SameSite=Strict).
//  - Every failure becomes an ApiError {status, code, message_ar, detail}. The API's error body is
//    {error: {code, message_ar, detail}}; FastAPI's own {detail} bodies (e.g. 422) are normalised too.
//  - 401 clears auth state and sends the user to /login (via the handler registered in app/router.tsx),
//    except on /login and /setup or when the caller passes `silent401`.
//  - Network failure → status 0, code "network_error", message_ar "تعذر الاتصال بالخادم".

import { ar } from "@/lib/i18n/ar";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly message_ar: string;
  readonly detail: unknown;

  constructor(init: { status: number; code: string; message_ar: string; detail?: unknown }) {
    super(`${init.status} ${init.code}: ${init.message_ar}`);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.message_ar = init.message_ar;
    this.detail = init.detail;
  }

  get isNetwork() {
    return this.status === 0;
  }
  get isUnauthorized() {
    return this.status === 401;
  }
  get isNotFound() {
    return this.status === 404;
  }
}

export function isApiError(err: unknown): err is ApiError {
  return err instanceof ApiError;
}

/** Arabic message for any thrown value (for toasts and inline error cards). */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message_ar;
  return ar.errors.unknown;
}

type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  query?: Record<string, QueryValue | QueryValue[]>;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Do not trigger the global 401 → /login redirect (route guards handle it themselves). */
  silent401?: boolean;
}

let unauthorizedHandler: (() => void) | null = null;

/** Registered once by the router: clears the query cache and navigates to /login. */
export function setUnauthorizedHandler(handler: () => void) {
  unauthorizedHandler = handler;
}

const AUTH_PAGES = ["/login", "/setup"];

export function notifyUnauthorized() {
  if (AUTH_PAGES.includes(window.location.pathname)) return;
  unauthorizedHandler?.();
}

function buildUrl(path: string, query?: RequestOptions["query"]): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, raw] of Object.entries(query)) {
    const values = Array.isArray(raw) ? raw : [raw];
    for (const v of values) {
      if (v === undefined || v === null || v === "") continue;
      params.append(key, String(v));
    }
  }
  const qs = params.toString();
  return qs ? `${path}${path.includes("?") ? "&" : "?"}${qs}` : path;
}

function fallbackMessage(status: number): { code: string; message_ar: string } {
  if (status === 400) return { code: "bad_request", message_ar: ar.errors.validation };
  if (status === 401) return { code: "unauthorized", message_ar: ar.errors.unauthorized };
  if (status === 403) return { code: "forbidden", message_ar: ar.errors.forbidden };
  if (status === 404) return { code: "not_found", message_ar: ar.errors.notFound };
  if (status === 409) return { code: "conflict", message_ar: ar.errors.conflict };
  if (status === 422) return { code: "validation_error", message_ar: ar.errors.validation };
  if (status === 429) return { code: "rate_limited", message_ar: ar.errors.rateLimited };
  if (status >= 500) return { code: "server_error", message_ar: ar.errors.server };
  return { code: "http_error", message_ar: ar.errors.unknown };
}

async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown;
  try {
    const text = await res.text();
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  const fallback = fallbackMessage(res.status);
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    const err = b.error;
    if (err && typeof err === "object") {
      const e = err as Record<string, unknown>;
      return new ApiError({
        status: res.status,
        code: typeof e.code === "string" ? e.code : fallback.code,
        message_ar: typeof e.message_ar === "string" && e.message_ar ? e.message_ar : fallback.message_ar,
        detail: e.detail,
      });
    }
    if ("detail" in b) return new ApiError({ status: res.status, ...fallback, detail: b.detail });
  }
  return new ApiError({ status: res.status, ...fallback, detail: body });
}

async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    if (opts.body instanceof FormData || opts.body instanceof Blob) {
      body = opts.body;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
  }

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method,
      headers,
      body,
      credentials: "include",
      signal: opts.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError({ status: 0, code: "network_error", message_ar: ar.errors.network, detail: String(err) });
  }

  if (!res.ok) {
    const error = await toApiError(res);
    if (res.status === 401 && !opts.silent401) notifyUnauthorized();
    throw error;
  }
  if (res.status === 204 || res.status === 205) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

export const api = {
  get: <T>(path: string, opts?: Omit<RequestOptions, "body">) => request<T>("GET", path, opts),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("POST", path, { ...opts, body }),
  put: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PUT", path, { ...opts, body }),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PATCH", path, { ...opts, body }),
  delete: <T>(path: string, opts?: RequestOptions) => request<T>("DELETE", path, opts),
};

/** Lists come as {items, total, page, page_size} or, from older endpoints, as a bare array. */
export function listItems<T>(data: { items?: T[] } | T[] | null | undefined): T[] {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  return Array.isArray(data.items) ? data.items : [];
}
