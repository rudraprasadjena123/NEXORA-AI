export function resolveApiBase(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    }
    return '';
  } catch {
    return '';
  }
}

const rawEnvBase =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env.VITE_API_BASE_URL as string | undefined)
    : undefined;
const API_BASE = resolveApiBase(rawEnvBase);

export class ApiError extends Error {
  readonly status: number;
  readonly requestId?: string;
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown, requestId?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.requestId = requestId;
  }
}

let inMemoryAccessToken: string | null = null;
let tokenProvider: (() => Promise<string | null>) | null = null;

export function setAccessToken(token: string | null) {
  inMemoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setTokenProvider(provider: (() => Promise<string | null>) | null) {
  tokenProvider = provider;
}

export function apiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${normalized}`;
}

export function isRemoteBackendConfigured(): boolean {
  return API_BASE.length > 0;
}

export function extractApiErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const rec = body as Record<string, unknown>;
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error;
    if (typeof rec.detail === 'string' && rec.detail.trim()) return rec.detail;
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message;
  }
  return fallback;
}

async function resolveBearerToken(): Promise<string | null> {
  if (tokenProvider) {
    try {
      const fresh = await tokenProvider();
      if (fresh) {
        inMemoryAccessToken = fresh;
        return fresh;
      }
    } catch {
      // Fall back to last known in-memory token if refresh throws transiently
    }
  }
  return inMemoryAccessToken;
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = headers.has('Authorization') ? null : await resolveBearerToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  // Never manually override Content-Type when sending FormData so browser sets multipart boundary
  if (init.body instanceof FormData && headers.has('Content-Type')) {
    headers.delete('Content-Type');
  }
  return fetch(apiUrl(path), {
    ...init,
    headers,
    credentials: API_BASE ? 'include' : 'same-origin',
  });
}

const TRANSIENT_STATUSES = new Set([502, 503, 504]);

export async function apiJson<T>(
  path: string,
  init: RequestInit = {},
  options: { retries?: number; fallbackError?: string } = {}
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const maxRetries = options.retries ?? (method === 'GET' ? 1 : 0);
  const fallbackError = options.fallbackError ?? 'Request failed. Please try again.';

  let attempt = 0;
  while (true) {
    try {
      const res = await apiFetch(path, init);
      const isJson = (res.headers.get('content-type') || '').includes('json');
      const payload = isJson ? await res.json().catch(() => null) : null;

      if (!res.ok) {
        if (TRANSIENT_STATUSES.has(res.status) && attempt < maxRetries) {
          attempt++;
          await new Promise((r) => setTimeout(r, 250 * attempt));
          continue;
        }
        const requestId =
          res.headers.get('x-request-id') ??
          (payload && typeof payload === 'object' && 'requestId' in payload
            ? String((payload as Record<string, unknown>).requestId)
            : undefined);
        throw new ApiError(
          res.status,
          extractApiErrorMessage(payload, fallbackError),
          payload,
          requestId
        );
      }

      return payload as T;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (attempt < maxRetries) {
        attempt++;
        await new Promise((r) => setTimeout(r, 250 * attempt));
        continue;
      }
      throw new ApiError(0, `Network error while calling ${path}.`);
    }
  }
}
