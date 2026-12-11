import fs from 'node:fs';
import path from 'node:path';

export const TRAY_MENU_LABELS = {
  OPEN_MAIN: '打开主界面',
  QUIT_AND_STOP: '退出（停止托管守护进程）',
} as const;

export const BACKGROUND_CLOSE_MARKER_FILE = 'background-close-confirmed';

export interface SingleInstanceAppLike {
  requestSingleInstanceLock(): boolean;
  quit(): void;
  on(event: 'second-instance', listener: () => void): unknown;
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
  appLike.on('second-instance', () => {
    onSecondInstance();
  });
  return true;
}

export function focusMainWindow(win: FocusableWindowLike | null | undefined): void {
  if (!win) return;
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  win.focus();
}

export type ClosePromptChoice = 'minimize' | 'quit';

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
): Promise<'allow-close' | 'hidden' | 'quit'> {
  if (deps.isQuitting) {
    return 'allow-close';
  }
  const markerPath = path.join(deps.homeDir, BACKGROUND_CLOSE_MARKER_FILE);
  const exists = deps.fileExists ?? ((p: string) => fs.existsSync(p));
  if (exists(markerPath)) {
    deps.hideWindow();
    return 'hidden';
  }

  const choice = await deps.confirmBackgroundClose();
  if (choice === 'minimize') {
    const write =
      deps.writeMarker ??
      ((p: string, content: string) => {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content, 'utf8');
      });
    try {
      write(markerPath, `${new Date().toISOString()}\n`);
    } catch {
      // Ignore disk write failure; still hide to tray.
    }
    deps.hideWindow();
    return 'hidden';
  }

  await deps.quitApp();
  return 'quit';
}

export type StartupErrorChoice = 'retry' | 'copy-diag' | 'open-log' | 'quit';

export interface StartDaemonFlowDeps<TResult> {
  ensureRunning: () => Promise<TResult>;
  stopIfOwned: () => Promise<void>;
  logFilePath: string;
  dataDir: string;
  recordCrashDiagnostic?: (err: unknown) => { filePath: string; reportText: string };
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
        if (choice === 'copy-diag') {
          if (diag?.reportText) {
            deps.copyToClipboard?.(diag.reportText);
          } else {
            deps.copyToClipboard?.(detail);
          }
          continue;
        }
        if (choice === 'open-log') {
          const target =
            diag?.filePath && exists(diag.filePath)
              ? diag.filePath
              : exists(deps.logFilePath)
                ? deps.logFilePath
                : deps.dataDir;
          await deps.openPath(target).catch(() => {});
          continue;
        }
        if (choice === 'retry') {
          break;
        }
        deps.exit(1);
        return null;
      }
    }
  }
}

/**
 * Safely resolves a static file under `webDistDir` for the `jk-app://` custom protocol.
 * Blocks path traversal and falls back non-asset SPA routes to `index.html`.
 */
export function resolveProtocolStaticFile(webDistDir: string, pathname: string): string | null {
  const resolvedBase = path.resolve(webDistDir);
  if (pathname === '/' || pathname === '' || pathname === '/index.html') {
    const indexPath = path.join(resolvedBase, 'index.html');
    return fs.existsSync(indexPath) ? indexPath : null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const rel = decoded.replace(/^\/+/, '');
  if (!rel) {
    const indexPath = path.join(resolvedBase, 'index.html');
    return fs.existsSync(indexPath) ? indexPath : null;
  }

  const target = path.resolve(resolvedBase, rel);
  const relative = path.relative(resolvedBase, target);
  if (!relative || relative === '.' || relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  if (fs.existsSync(target) && fs.statSync(target).isFile()) {
    return target;
  }
  if (pathname.startsWith('/assets/')) {
    return null;
  }
  const indexPath = path.join(resolvedBase, 'index.html');
  return fs.existsSync(indexPath) ? indexPath : null;
}
