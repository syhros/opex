/**
 * Thin fetch wrapper for the opex API (see packages/shared/src/api.ts for the contract).
 * - same-origin cookies (credentials: 'include')
 * - typed ApiError for non-2xx responses
 * - a 401 calls the registered unauthorized handler (redirect to /login)
 */
import type { ApiError as ApiErrorBody } from '@opex/shared';
import { currentScope, scopedApiPath } from './serverScope';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
  get isNetwork(): boolean {
    return this.status === 0;
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

type Query = Record<string, string | number | boolean | null | undefined>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
  /** Survive page unload (progress / session stop). */
  keepalive?: boolean;
  /** Don't trigger the global 401 handler (auth probes). */
  silent401?: boolean;
  headers?: Record<string, string>;
  /** Which server to ask, overriding the page's (null: this server, even on a friend's pages). */
  scope?: number | null;
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

export function buildUrl(path: string, query?: Query, scope: number | null = currentScope()): string {
  // On a friend's server's pages (/s/<id>/…) library calls go through this server's proxy.
  const url = scopedApiPath(path.startsWith('/') ? path : `/api/${path}`, scope);
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

export async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) {
    body = opts.body;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query, opts.scope === undefined ? currentScope() : opts.scope), {
      method,
      headers,
      body,
      credentials: 'include',
      signal: opts.signal,
      keepalive: opts.keepalive,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'network', 'Can’t reach the opex server. Check your connection.');
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const b = (data && typeof data === 'object' ? data : {}) as Partial<ApiErrorBody>;
    const err = new ApiError(
      res.status,
      b.error ?? (res.status === 429 ? 'rate_limited' : `http_${res.status}`),
      b.message ?? defaultMessage(res.status),
      b.details,
    );
    if (res.status === 401 && !opts.silent401) onUnauthorized?.();
    throw err;
  }
  return data as T;
}

function defaultMessage(status: number): string {
  if (status === 401) return 'Sign in required';
  if (status === 403) return 'You don’t have permission to do that';
  if (status === 404) return 'Not found';
  if (status === 429) return 'Too many attempts. Wait a minute and try again.';
  if (status >= 500) return 'The server hit a problem. Try again.';
  return `Request failed (${status})`;
}

export const api = {
  get: <T>(path: string, opts?: RequestOptions) => request<T>('GET', path, opts),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('POST', path, { ...opts, body }),
  put: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PUT', path, { ...opts, body }),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PATCH', path, { ...opts, body }),
  del: <T>(path: string, opts?: RequestOptions) => request<T>('DELETE', path, opts),
};

/**
 * Fire-and-forget request that survives page unload: fetch keepalive, with a
 * sendBeacon fallback (POST only).
 */
export function beacon(method: 'POST' | 'DELETE' | 'PUT', path: string, body?: unknown): void {
  const url = buildUrl(path);
  try {
    void fetch(url, {
      method,
      keepalive: true,
      credentials: 'include',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).catch(() => undefined);
  } catch {
    if (method === 'POST' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(url, new Blob([JSON.stringify(body ?? {})], { type: 'application/json' }));
    }
  }
}

/** Accept either `T[]` or `{ items: T[] }` (list endpoints whose envelope isn't pinned in the contract). */
export function asArray<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    for (const key of ['items', 'results', 'entries', 'data']) {
      if (Array.isArray(o[key])) return o[key] as T[];
    }
  }
  return [];
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong';
}
