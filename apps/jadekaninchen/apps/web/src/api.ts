declare global {
  interface Window {
    jkDesktop?: {
      invoke?: (action: string, payload?: unknown) => Promise<unknown>;
      request?: (method: string, path: string, body?: unknown) => Promise<unknown>;
    };
  }
}

const TOKEN_STORAGE_KEY = 'jk_control_token';

export class AuthRequiredError extends Error {
  constructor(message = 'Unauthorized: missing or invalid X-JK-Token') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

export function isElectronBridge(): boolean {
  return typeof window !== 'undefined' && typeof window.jkDesktop?.request === 'function';
}

export function bootstrapControlToken(): string {
  if (typeof window === 'undefined' || isElectronBridge()) return '';
  try {
    const params = new URLSearchParams(window.location.search);
    const urlTok = (params.get('token') || '').trim();
    if (urlTok) {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, urlTok);
      params.delete('token');
      const qs = params.toString();
      const clean = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash;
      window.history.replaceState({}, '', clean);
      return urlTok;
    }
    return (window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function getStoredToken(): string {
  try {
    return (window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setStoredToken(token: string): void {
  try {
    const clean = token.trim();
    if (clean) {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, clean);
    } else {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors in private mode
  }
}

export async function apiRequest<T>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown } = {},
): Promise<T> {
  const method = options.method ?? 'GET';

  if (isElectronBridge()) {
    return (await window.jkDesktop!.request!(method, path, options.body)) as T;
  }

  const token = getStoredToken();
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  if (token) {
    headers['x-jk-token'] = token;
  }

  const res = await fetch(path, {
    method,
    cache: 'no-store',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    human?: { title?: string; suggestion?: string };
  };

  if (res.status === 401) {
    throw new AuthRequiredError(data.error || 'HTTP 401');
  }

  if (!res.ok) {
    const msg = data.human?.title
      ? `${data.human.title}：${data.human.suggestion ?? ''}`
      : data.error || `HTTP ${res.status}`;
    throw new Error(msg);
  }

  return data as T;
}
