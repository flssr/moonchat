import type { DesktopAppMeta, UpdateCheckResult } from "./types.js";

declare global {
  interface Window {
    jkDesktop?: {
      getAppMeta?: () => Promise<DesktopAppMeta>;
      setAutoLaunch?: (enabled: boolean) => Promise<{ enabled: boolean }>;
      checkForUpdates?: () => Promise<UpdateCheckResult>;
      pickDirectory?: (
        defaultPath?: string,
      ) => Promise<{ canceled: boolean; path: string }>;
      openExternal?: (url: string) => Promise<void>;
    };
  }
}

const TOKEN_STORAGE_KEY = "jk_control_token";

export class AuthRequiredError extends Error {
  constructor(message = "Unauthorized: missing or invalid X-JK-Token") {
    super(message);
    this.name = "AuthRequiredError";
  }
}

export function isElectronBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.jkDesktop?.getAppMeta === "function"
  );
}

export async function getDesktopAppMeta(): Promise<DesktopAppMeta | null> {
  if (!isElectronBridge() || !window.jkDesktop?.getAppMeta) return null;
  return window.jkDesktop.getAppMeta();
}

export async function setDesktopAutoLaunch(
  enabled: boolean,
): Promise<{ enabled: boolean }> {
  if (!window.jkDesktop?.setAutoLaunch) {
    throw new Error("Auto-launch is only available in the desktop app.");
  }
  return window.jkDesktop.setAutoLaunch(enabled);
}

export async function checkDesktopUpdates(): Promise<UpdateCheckResult> {
  if (!window.jkDesktop?.checkForUpdates) {
    throw new Error("Update check is only available in the desktop app.");
  }
  return window.jkDesktop.checkForUpdates();
}

export async function pickDesktopDirectory(
  defaultPath?: string,
): Promise<{ canceled: boolean; path: string }> {
  if (!window.jkDesktop?.pickDirectory) {
    return { canceled: true, path: "" };
  }
  return window.jkDesktop.pickDirectory(defaultPath);
}

export async function openExternalUrl(url: string): Promise<void> {
  if (window.jkDesktop?.openExternal) {
    await window.jkDesktop.openExternal(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export function bootstrapControlToken(): string {
  if (typeof window === "undefined" || isElectronBridge()) return "";
  try {
    const params = new URLSearchParams(window.location.search);
    const urlTok = (params.get("token") || "").trim();
    if (urlTok) {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, urlTok);
      params.delete("token");
      const qs = params.toString();
      const clean =
        window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash;
      window.history.replaceState({}, "", clean);
      return urlTok;
    }
    return (window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function getStoredToken(): string {
  try {
    return (window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || "").trim();
  } catch {
    return "";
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
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: unknown;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  // In Electron desktop mode, main-process webRequest.onBeforeSendHeaders injects X-JK-Token;
  // the renderer never stores or reads the token.
  if (!isElectronBridge()) {
    const token = getStoredToken();
    if (token) {
      headers["x-jk-token"] = token;
    }
  }

  const res = await fetch(path, {
    method,
    cache: "no-store",
    headers,
    signal: options.signal,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    human?: { title?: string; suggestion?: string };
  };

  if (res.status === 401) {
    throw new AuthRequiredError(data.error || "HTTP 401");
  }

  if (!res.ok) {
    const msg = data.human?.title
      ? data.human.suggestion
        ? `${data.human.title}: ${data.human.suggestion}`
        : data.human.title
      : data.error || `HTTP ${res.status}`;
    throw new Error(msg);
  }

  return data as T;
}
