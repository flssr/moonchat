import fs from "node:fs";
import path from "node:path";

export const TRAY_MENU_LABELS = {
  OPEN_MAIN: "打开主界面",
  QUIT_AND_STOP: "退出（停止托管守护进程）",
} as const;

export const BACKGROUND_CLOSE_MARKER_FILE = "background-close-confirmed";

const ALLOWED_LOOPBACK_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "::1",
  "[::1]",
]);

export interface SingleInstanceAppLike {
  requestSingleInstanceLock(): boolean;
  quit(): void;
  on(event: "second-instance", listener: () => void): unknown;
}

export interface FocusableWindowLike {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

/**
 * Enforces a single desktop App instance:
 * - Second launch exits immediately without spawning a duplicate daemon or window.
 * - Primary instance listens to `second-instance` and brings the existing window to front.
 */
export function acquireSingleInstance(
  appLike: SingleInstanceAppLike,
  onSecondInstance: () => void,
): boolean {
  const gotLock = appLike.requestSingleInstanceLock();
  if (!gotLock) {
    appLike.quit();
    return false;
  }
  appLike.on("second-instance", () => {
    onSecondInstance();
  });
  return true;
}

export function focusMainWindow(
  win: FocusableWindowLike | null | undefined,
): void {
  if (!win) return;
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  win.focus();
}

export type ClosePromptChoice = "minimize" | "quit";

export interface BackgroundCloseFlowDeps {
  isQuitting: boolean;
  homeDir: string;
  confirmBackgroundClose: () => Promise<ClosePromptChoice>;
  hideWindow: () => void;
  quitApp: () => Promise<void> | void;
  fileExists?: (targetPath: string) => boolean;
  writeMarker?: (targetPath: string, content: string) => void;
}

/**
 * First-time close-to-background confirmation (matching DSH Desktop UX):
 * - If already quitting -> allow close.
 * - If `$JADEKANINCHEN_HOME/background-close-confirmed` exists -> hide immediately to tray.
 * - Otherwise ask once whether to minimize to tray (writes marker) or quit completely.
 */
export async function handleWindowCloseToTray(
  deps: BackgroundCloseFlowDeps,
): Promise<"allow-close" | "hidden" | "quit"> {
  if (deps.isQuitting) {
    return "allow-close";
  }
  const markerPath = path.join(deps.homeDir, BACKGROUND_CLOSE_MARKER_FILE);
  const exists = deps.fileExists ?? ((p: string) => fs.existsSync(p));
  if (exists(markerPath)) {
    deps.hideWindow();
    return "hidden";
  }

  const choice = await deps.confirmBackgroundClose();
  if (choice === "minimize") {
    const write =
      deps.writeMarker ??
      ((p: string, content: string) => {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content, "utf8");
      });
    try {
      write(markerPath, `${new Date().toISOString()}\n`);
    } catch {
      // Ignore disk write failure; still hide to tray.
    }
    deps.hideWindow();
    return "hidden";
  }

  await deps.quitApp();
  return "quit";
}

export type StartupErrorChoice = "retry" | "copy-diag" | "open-log" | "quit";

export interface StartDaemonFlowDeps<TResult> {
  ensureRunning: () => Promise<TResult>;
  stopIfOwned: () => Promise<void>;
  logFilePath: string;
  dataDir: string;
  recordCrashDiagnostic?: (err: unknown) => {
    filePath: string;
    reportText: string;
  };
  showFailureDialog: (info: {
    detail: string;
    logFilePath: string;
    crashLogPath?: string;
    reportText?: string;
  }) => Promise<StartupErrorChoice>;
  copyToClipboard?: (text: string) => void;
  openPath: (targetPath: string) => Promise<void>;
  exit: (code: number) => void;
  fileExists?: (targetPath: string) => boolean;
}

/**
 * Starts the managed daemon with a clear interactive error recovery loop:
 * - Never leaves a blank window when daemon fails to start.
 * - Writes a structured crash diagnostic log and lets the user retry, copy diagnostics,
 *   open the log file / data directory, or quit cleanly with exit code 1.
 */
export async function startDaemonWithRecovery<TResult>(
  deps: StartDaemonFlowDeps<TResult>,
): Promise<TResult | null> {
  const exists = deps.fileExists ?? ((p: string) => fs.existsSync(p));

  while (true) {
    try {
      return await deps.ensureRunning();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      await deps.stopIfOwned().catch(() => {});
      const diag = deps.recordCrashDiagnostic?.(err);

      while (true) {
        const choice = await deps.showFailureDialog({
          detail,
          logFilePath: deps.logFilePath,
          crashLogPath: diag?.filePath,
          reportText: diag?.reportText,
        });
        if (choice === "copy-diag") {
          if (diag?.reportText) {
            deps.copyToClipboard?.(diag.reportText);
          } else {
            deps.copyToClipboard?.(detail);
          }
          continue;
        }
        if (choice === "open-log") {
          const target =
            diag?.filePath && exists(diag.filePath)
              ? diag.filePath
              : exists(deps.logFilePath)
                ? deps.logFilePath
                : deps.dataDir;
          await deps.openPath(target).catch(() => {});
          continue;
        }
        if (choice === "retry") {
          break;
        }
        deps.exit(1);
        return null;
      }
    }
  }
}

/**
 * Validates that `controlUrl` is an HTTP loopback URL with an explicit port
 * and returns its normalized origin (e.g. `http://127.0.0.1:54321`).
 */
export function parseLoopbackOrigin(controlUrl: string): string {
  const parsed = new URL(controlUrl);
  if (parsed.protocol !== "http:") {
    throw new Error(`Expected http:// loopback daemon URL, got: ${controlUrl}`);
  }
  if (!ALLOWED_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Refused non-loopback daemon host: ${controlUrl}`);
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Expected explicit daemon port, got: ${controlUrl}`);
  }
  return parsed.origin;
}

/**
 * Strict origin match (`protocol + host + port`):
 * `http://127.0.0.1:54321/api/status` matches ONLY `http://127.0.0.1:54321`.
 * Never matches a different port, `localhost`, `https:`, or any external host.
 */
export function isExactOriginMatch(
  requestUrl: string,
  targetOrigin: string,
): boolean {
  if (!targetOrigin) return false;
  try {
    return new URL(requestUrl).origin === targetOrigin;
  } catch {
    return false;
  }
}

export interface BeforeSendHeadersDetailsLike {
  url: string;
  requestHeaders: Record<string, string>;
}

export type BeforeSendHeadersListenerLike = (
  details: BeforeSendHeadersDetailsLike,
  callback: (response: { requestHeaders?: Record<string, string> }) => void,
) => void;

export interface WebRequestLike {
  onBeforeSendHeaders(listener: null): void;
  onBeforeSendHeaders(
    filter: { urls: string[] },
    listener: BeforeSendHeadersListenerLike | null,
  ): void;
}

/**
 * Installs (or replaces) the main-process `onBeforeSendHeaders` hook that injects `X-JK-Token`
 * ONLY for requests matching the daemon's exact loopback origin (`host + port`).
 * Always clears any previous listener first (`onBeforeSendHeaders(null)`) so daemon restarts
 * on a new ephemeral port never stack listeners or leak tokens to an old port.
 */
export function installLoopbackTokenInjector(
  webRequest: WebRequestLike,
  controlUrl: string,
  controlToken: string,
): { targetOrigin: string; uninstall: () => void } {
  webRequest.onBeforeSendHeaders(null);

  const targetOrigin = parseLoopbackOrigin(controlUrl);
  const cleanToken = controlToken.trim();

  webRequest.onBeforeSendHeaders(
    { urls: [`${targetOrigin}/*`] },
    (details, callback) => {
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(details.requestHeaders ?? {})) {
        if (key.toLowerCase() === "x-jk-token") continue;
        headers[key] = value;
      }
      if (cleanToken && isExactOriginMatch(details.url, targetOrigin)) {
        headers["X-JK-Token"] = cleanToken;
      }
      callback({ requestHeaders: headers });
    },
  );

  return {
    targetOrigin,
    uninstall: () => {
      webRequest.onBeforeSendHeaders(null);
    },
  };
}

export interface NavigationWebContentsLike {
  on(
    event: "will-navigate",
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): unknown;
  setWindowOpenHandler(
    handler: (details: { url: string }) => { action: "deny" | "allow" },
  ): void;
}

/**
 * Navigation guardrails for the desktop window:
 * - `will-navigate`: allows ONLY the active daemon loopback origin; blocks all other URLs.
 * - `setWindowOpenHandler`: ALWAYS denies opening new in-app windows; optionally delegates
 *   explicit `https://` links to the OS browser.
 */
export function attachNavigationGuards(
  webContents: NavigationWebContentsLike,
  getAllowedOrigin: () => string,
  openExternal?: (url: string) => void,
): void {
  webContents.on("will-navigate", (event, url) => {
    if (!isExactOriginMatch(url, getAllowedOrigin())) {
      event.preventDefault();
    }
  });

  webContents.setWindowOpenHandler(({ url }) => {
    if (openExternal) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "https:") {
          openExternal(parsed.toString());
        }
      } catch {
        // ignore invalid URL
      }
    }
    return { action: "deny" };
  });
}
