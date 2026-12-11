import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  shell,
  Tray,
} from 'electron';
import {
  acquireSingleInstance,
  focusMainWindow,
  handleWindowCloseToTray,
  resolveProtocolStaticFile,
  startDaemonWithRecovery,
  TRAY_MENU_LABELS,
  type ClosePromptChoice,
  type StartupErrorChoice,
} from './app-lifecycle.js';
import type { DesktopControlClient } from './control-client.js';
import {
  DaemonLaunchError,
  DaemonLauncher,
  DaemonVersionMismatchError,
} from './daemon-launcher.js';
import { writeCrashDiagnosticLog, type CrashPhase } from './diagnostics.js';
import { checkForUpdates } from './updater.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD_CJS = path.resolve(__dirname, './preload.cjs');
export const APP_PROTOCOL_SCHEME = 'jk-app';
export const APP_ENTRY_URL = `${APP_PROTOCOL_SCHEME}://app/`;

// Register privileged custom protocol BEFORE app.whenReady so the renderer runs on `jk-app://app/`
// and never sees `127.0.0.1`, ephemeral ports, or `X-JK-Token`.
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_PROTOCOL_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

const PROTOCOL_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function readShellPackageVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {
    // fall back to Electron app.getVersion()
  }
  return app.getVersion();
}

function resolveRuntimeAssets() {
  if (app.isPackaged) {
    const res = process.resourcesPath;
    return {
      rendererHtml: path.join(res, 'web', 'index.html'),
      daemonCliPath: path.join(res, 'daemon', 'dist', 'cli.js'),
      wsProtoPath: path.join(res, 'proto', 'ws.proto'),
      webDistDir: path.join(res, 'web'),
      iconPath: path.join(res, 'assets', 'icon.png'),
    };
  }
  return {
    rendererHtml: path.resolve(__dirname, '../../web/dist/index.html'),
    daemonCliPath: path.resolve(__dirname, '../../daemon/dist/cli.js'),
    wsProtoPath: undefined,
    webDistDir: path.resolve(__dirname, '../../web/dist'),
    iconPath: path.resolve(__dirname, '../build/icon.png'),
  };
}

export const SECURE_WEB_PREFERENCES = {
  preload: PRELOAD_CJS,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
} as const;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let closePromptInFlight = false;
let shutdownCompleted = false;
let protocolRegistered = false;
let controlClient: DesktopControlClient | null = null;
let launcher: DaemonLauncher | null = null;
let recoveryDialogOpen = false;

function loadAppIcon(iconPath: string) {
  if (fs.existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) return img;
  }
  // Inline SVG fallback (matches integrations/jadekaninchen/icon.svg)
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="64" height="64" fill="none">' +
    '<rect width="24" height="24" rx="5" fill="#0f1318"/>' +
    '<rect x="2.5" y="4.5" width="19" height="13" rx="3.5" stroke="#4a7dff" stroke-width="1.6"/>' +
    '<path d="M7 20.2l3.4-2.7" stroke="#4a7dff" stroke-width="1.6" stroke-linecap="round"/>' +
    '<circle cx="8.2" cy="11" r="1.35" fill="#4a7dff"/>' +
    '<circle cx="12" cy="11" r="1.35" fill="#4a7dff"/>' +
    '<circle cx="15.8" cy="11" r="1.35" fill="#4a7dff"/></svg>';
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
  );
}

function registerAppProtocol(webDistDir: string): void {
  if (protocolRegistered) return;
  protocolRegistered = true;

  protocol.handle(APP_PROTOCOL_SCHEME, async (request) => {
    const reqUrl = new URL(request.url);
    // Proxy /api/* through main process to ephemeral loopback daemon with in-memory X-JK-Token.
    if (reqUrl.pathname === '/api' || reqUrl.pathname.startsWith('/api/')) {
      if (!launcher || !launcher.controlUrl) {
        return new Response(JSON.stringify({ error: 'Daemon is not ready' }), {
          status: 503,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }
      const targetUrl = `${launcher.controlUrl}${reqUrl.pathname}${reqUrl.search}`;
      const headers = new Headers();
      const contentType = request.headers.get('content-type');
      if (contentType) headers.set('content-type', contentType);
      if (launcher.controlToken) {
        headers.set('x-jk-token', launcher.controlToken);
      }
      const hasBody = !['GET', 'HEAD'].includes(request.method.toUpperCase());
      const upstream = await fetch(targetUrl, {
        method: request.method,
        headers,
        body: hasBody ? await request.arrayBuffer() : undefined,
        signal: AbortSignal.timeout(15_000),
      });
      const respHeaders = new Headers();
      const upstreamType = upstream.headers.get('content-type');
      if (upstreamType) respHeaders.set('content-type', upstreamType);
      respHeaders.set('cache-control', 'no-store');
      return new Response(await upstream.arrayBuffer(), {
        status: upstream.status,
        headers: respHeaders,
      });
    }

    const filePath = resolveProtocolStaticFile(webDistDir, reqUrl.pathname);
    if (!filePath) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = PROTOCOL_MIME_TYPES[ext] ?? 'application/octet-stream';
    const data = fs.readFileSync(filePath);
    return new Response(data, {
      status: 200,
      headers: {
        'content-type': contentType,
        'cache-control': reqUrl.pathname.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-store',
      },
    });
  });
}

function showOrCreateMainWindow(iconPath: string): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    focusMainWindow(mainWindow);
    return mainWindow;
  }

  const icon = loadAppIcon(iconPath);
  const win = new BrowserWindow({
    width: 1140,
    height: 780,
    minWidth: 880,
    minHeight: 600,
    title: 'Jadekaninchen',
    icon,
    backgroundColor: '#0f1318',
    show: false,
    webPreferences: SECURE_WEB_PREFERENCES,
  });

  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });

  void win.loadURL(APP_ENTRY_URL);

  win.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    if (closePromptInFlight) return;
    closePromptInFlight = true;
    const homeDir = launcher?.dataDir ?? app.getPath('userData');
    void handleWindowCloseToTray({
      isQuitting,
      homeDir,
      confirmBackgroundClose: async (): Promise<ClosePromptChoice> => {
        const res = await dialog.showMessageBox(win, {
          type: 'info',
          title: 'Jadekaninchen 仍在后台运行',
          message: '关闭窗口后应用将在后台继续运行',
          detail:
            '最小化到系统托盘后，你的 Agent 会继续保持在线。\n如需彻底退出，请在系统托盘图标右键选择「退出（停止托管守护进程）」。',
          buttons: ['最小化到托盘（不再提示）', '直接退出'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        return res.response === 1 ? 'quit' : 'minimize';
      },
      hideWindow: () => {
        if (!win.isDestroyed()) win.hide();
      },
      quitApp: () => quitAppAndStopDaemon(),
    }).finally(() => {
      closePromptInFlight = false;
    });
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  mainWindow = win;
  return win;
}

function setupTray(iconPath: string): void {
  const trayImg = loadAppIcon(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(trayImg);
  tray.setToolTip('Jadekaninchen');

  const menu = Menu.buildFromTemplate([
    {
      label: TRAY_MENU_LABELS.OPEN_MAIN,
      click: () => {
        showOrCreateMainWindow(iconPath);
      },
    },
    { type: 'separator' },
    {
      label: TRAY_MENU_LABELS.QUIT_AND_STOP,
      click: () => {
        void quitAppAndStopDaemon();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    showOrCreateMainWindow(iconPath);
  });
}

async function quitAppAndStopDaemon(): Promise<void> {
  if (isQuitting && shutdownCompleted) {
    app.quit();
    return;
  }
  isQuitting = true;
  if (!shutdownCompleted) {
    shutdownCompleted = true;
    await launcher?.stopIfOwned().catch(() => {});
  }
  app.quit();
}

function isAutoLaunchSupported(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin';
}

function readAutoLaunchEnabled(): boolean {
  if (!isAutoLaunchSupported()) return false;
  try {
    return Boolean(app.getLoginItemSettings().openAtLogin);
  } catch {
    return false;
  }
}

function applyAutoLaunch(enabled: boolean): boolean {
  if (!isAutoLaunchSupported()) return false;
  if (app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: enabled });
  } else {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: process.execPath,
      args: [path.resolve(app.getAppPath())],
    });
  }
  return readAutoLaunchEnabled();
}

function recordCrash(
  homeDir: string,
  appVersion: string,
  phase: CrashPhase,
  detail: string,
  extra?: { daemonPid?: number | null; stderrTail?: string[] },
) {
  return writeCrashDiagnosticLog({
    homeDir,
    appVersion,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    platform: `${process.platform}-${process.arch}`,
    locale: app.getLocale(),
    shellPid: process.pid,
    daemonPid: extra?.daemonPid ?? launcher?.ownedPid ?? null,
    phase,
    detail,
    stderrTail: extra?.stderrTail ?? launcher?.stderrTail,
  });
}

async function showRecoveryMessageBox(info: {
  title: string;
  message: string;
  detail: string;
  logFilePath: string;
  crashLogPath?: string;
}): Promise<StartupErrorChoice> {
  const extraLog = info.crashLogPath
    ? `\n诊断日志：${info.crashLogPath}`
    : `\n日志文件：${info.logFilePath}`;
  const result = await dialog.showMessageBox({
    type: 'error',
    title: info.title,
    message: info.message,
    detail: `${info.detail}\n${extraLog}`,
    buttons: ['重试', '复制诊断信息', '查看日志', '退出'],
    defaultId: 0,
    cancelId: 3,
    noLink: true,
  });
  if (result.response === 0) return 'retry';
  if (result.response === 1) return 'copy-diag';
  if (result.response === 2) return 'open-log';
  return 'quit';
}

function registerIpc(appVersion: string): void {
  ipcMain.handle(
    'jk:request',
    async (_event, req: { method: string; path: string; body?: unknown }) => {
      if (!controlClient) {
        throw new Error('Control API client is not initialized');
      }
      return controlClient.apiRequest(req.method, req.path, req.body);
    },
  );

  ipcMain.handle('jk:app-meta', () => ({
    version: appVersion,
    autoLaunch: readAutoLaunchEnabled(),
    autoLaunchSupported: isAutoLaunchSupported(),
    packaged: app.isPackaged,
    protocol: APP_PROTOCOL_SCHEME,
  }));

  ipcMain.handle('jk:set-auto-launch', (_event, req: { enabled?: boolean }) => {
    const enabled = applyAutoLaunch(Boolean(req?.enabled));
    return { enabled };
  });

  ipcMain.handle('jk:check-updates', async () => {
    return checkForUpdates({
      currentVersion: appVersion,
    });
  });

  ipcMain.handle('jk:pick-directory', async (_event, req?: { defaultPath?: string }) => {
    const dialogOpts: Electron.OpenDialogOptions = {
      title: '选择工作区根目录',
      defaultPath:
        typeof req?.defaultPath === 'string' && req.defaultPath.trim()
          ? req.defaultPath.trim()
          : undefined,
      properties: ['openDirectory', 'createDirectory'],
    };
    const res =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true, path: '' };
    }
    return { canceled: false, path: res.filePaths[0] };
  });

  ipcMain.handle('jk:open-external', async (_event, req: { url?: string }) => {
    const raw = String(req?.url ?? '').trim();
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') {
      throw new Error(`Refused non-HTTPS external URL: ${raw}`);
    }
    await shell.openExternal(parsed.toString());
  });

  ipcMain.handle('jk:control', async (_event, req: { action: string; payload?: Record<string, unknown> }) => {
    if (!controlClient) {
      throw new Error('Control API client is not initialized');
    }
    const p = req.payload ?? {};
    switch (req.action) {
      case 'getStatus':
        return controlClient.getStatus();
      case 'listAccounts':
        return controlClient.listAccounts();
      case 'addAccount':
        return controlClient.addAccount(p as Parameters<DesktopControlClient['addAccount']>[0]);
      case 'startAccount':
        return controlClient.startAccount(String(p.id));
      case 'stopAccount':
        return controlClient.stopAccount(String(p.id));
      case 'deleteAccount':
        return controlClient.deleteAccount(String(p.id));
      case 'listPresets':
        return controlClient.listPresets();
      case 'savePreset':
        return controlClient.savePreset(p);
      case 'deletePreset':
        return controlClient.deletePreset(String(p.id));
      case 'getMood':
        return controlClient.getMood(String(p.accountId));
      case 'setMood':
        return controlClient.setMood(
          String(p.accountId),
          Number(p.value),
          typeof p.reason === 'string' ? p.reason : undefined,
        );
      case 'listMemoryConversations':
        return controlClient.listMemoryConversations(String(p.accountId));
      case 'getMemoryFiles':
        return controlClient.getMemoryFiles(String(p.accountId), String(p.convKey));
      case 'saveMemoryFiles':
        return controlClient.saveMemoryFiles(String(p.accountId), String(p.convKey), {
          memoryMd: typeof p.memoryMd === 'string' ? p.memoryMd : undefined,
          summaryMd: typeof p.summaryMd === 'string' ? p.summaryMd : undefined,
        });
      case 'recallMemory':
        return controlClient.recallMemory(
          String(p.accountId),
          String(p.convKey),
          String(p.query ?? ''),
          Number(p.limit ?? 8),
        );
      case 'getCost':
        return controlClient.getCost(String(p.accountId));
      case 'getProactive':
        return controlClient.getProactive(String(p.accountId));
      case 'getLogs':
        return controlClient.getLogs(
          Number(p.limit ?? 120),
          typeof p.accountId === 'string' ? p.accountId : undefined,
        );
      default:
        throw new Error(`Unsupported control action: ${req.action}`);
    }
  });
}

// Enforce single instance BEFORE starting daemon or creating any window.
const hasSingleInstanceLock = acquireSingleInstance(app, () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    focusMainWindow(mainWindow);
  }
});

if (hasSingleInstanceLock) {
  void app.whenReady().then(async () => {
    const appVersion = readShellPackageVersion();
    const assets = resolveRuntimeAssets();
    const explicitPort = process.env.JK_CONTROL_PORT ? Number(process.env.JK_CONTROL_PORT) : 0;

    launcher = new DaemonLauncher({
      host: process.env.JK_CONTROL_HOST || '127.0.0.1',
      port: Number.isFinite(explicitPort) && explicitPort > 0 ? explicitPort : 0,
      homeDir: process.env.JADEKANINCHEN_HOME,
      daemonCliPath: assets.daemonCliPath,
      wsProtoPath: assets.wsProtoPath,
      webDistDir: assets.webDistDir,
      expectedVersion: appVersion,
      onUnexpectedExit: (exitInfo) => {
        if (isQuitting || recoveryDialogOpen) return;
        recoveryDialogOpen = true;
        const detail = `后台服务意外退出（code=${exitInfo.code ?? 'null'}, signal=${exitInfo.signal ?? 'null'}）`;
        const diag = recordCrash(launcher!.dataDir, appVersion, 'daemon-exit', detail, {
          daemonPid: exitInfo.pid,
          stderrTail: exitInfo.stderrTail,
        });
        console.error('[jadekaninchen-desktop] Managed daemon crashed:', detail, diag.filePath);
        void (async () => {
          try {
            const recovered = await startDaemonWithRecovery({
              ensureRunning: async () => {
                // First present the crash dialog before attempting restart
                while (true) {
                  const choice = await showRecoveryMessageBox({
                    title: 'Jadekaninchen 后台服务意外退出',
                    message: '后台服务已中断，可以尝试重新拉起或复制诊断信息。',
                    detail,
                    logFilePath: launcher!.logFilePath,
                    crashLogPath: diag.filePath,
                  });
                  if (choice === 'copy-diag') {
                    clipboard.writeText(diag.reportText);
                    continue;
                  }
                  if (choice === 'open-log') {
                    await shell.openPath(fs.existsSync(diag.filePath) ? diag.filePath : launcher!.dataDir);
                    continue;
                  }
                  if (choice === 'quit') {
                    isQuitting = true;
                    app.exit(1);
                    return null;
                  }
                  return launcher!.ensureRunning();
                }
              },
              stopIfOwned: () => launcher!.stopIfOwned(),
              logFilePath: launcher!.logFilePath,
              dataDir: launcher!.dataDir,
              recordCrashDiagnostic: (err) => {
                const phase: CrashPhase =
                  err instanceof DaemonVersionMismatchError ? 'version-lockstep' : 'daemon-start';
                return recordCrash(
                  launcher!.dataDir,
                  appVersion,
                  phase,
                  err instanceof Error ? err.message : String(err),
                  { stderrTail: err instanceof DaemonLaunchError ? err.stderrTail : undefined },
                );
              },
              showFailureDialog: (info) =>
                showRecoveryMessageBox({
                  title: 'Jadekaninchen 启动失败',
                  message: '后台服务未能恢复运行',
                  detail: info.detail,
                  logFilePath: info.logFilePath,
                  crashLogPath: info.crashLogPath,
                }),
              copyToClipboard: (text) => clipboard.writeText(text),
              openPath: async (targetPath) => {
                await shell.openPath(targetPath);
              },
              exit: (code) => {
                isQuitting = true;
                app.exit(code);
              },
            });
            if (recovered && 'client' in recovered && recovered.client) {
              controlClient = recovered.client;
            }
          } finally {
            recoveryDialogOpen = false;
          }
        })();
      },
    });

    try {
      const started = await startDaemonWithRecovery({
        ensureRunning: () => launcher!.ensureRunning(),
        stopIfOwned: () => launcher!.stopIfOwned(),
        logFilePath: launcher.logFilePath,
        dataDir: launcher.dataDir,
        recordCrashDiagnostic: (err) => {
          const phase: CrashPhase =
            err instanceof DaemonVersionMismatchError ? 'version-lockstep' : 'daemon-start';
          return recordCrash(
            launcher!.dataDir,
            appVersion,
            phase,
            err instanceof Error ? err.message : String(err),
            { stderrTail: err instanceof DaemonLaunchError ? err.stderrTail : undefined },
          );
        },
        showFailureDialog: (info) =>
          showRecoveryMessageBox({
            title: 'Jadekaninchen 启动失败',
            message: '后台服务未能正常启动',
            detail: info.detail,
            logFilePath: info.logFilePath,
            crashLogPath: info.crashLogPath,
          }),
        copyToClipboard: (text) => clipboard.writeText(text),
        openPath: async (targetPath) => {
          await shell.openPath(targetPath);
        },
        exit: (code) => {
          isQuitting = true;
          app.exit(code);
        },
      });

      if (!started) {
        return;
      }

      controlClient = started.client;
      registerAppProtocol(assets.webDistDir);
      registerIpc(appVersion);
      setupTray(assets.iconPath);
      showOrCreateMainWindow(assets.iconPath);

      app.on('activate', () => {
        showOrCreateMainWindow(assets.iconPath);
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const diag = recordCrash(launcher.dataDir, appVersion, 'main-fatal', detail);
      console.error('[jadekaninchen-desktop] Fatal startup error:', detail, diag.filePath);
      dialog.showErrorBox(
        'Jadekaninchen 启动失败',
        `应用启动时发生未预期错误：\n\n${detail}\n\n诊断日志：${diag.filePath}`,
      );
      await launcher.stopIfOwned().catch(() => {});
      app.exit(1);
    }
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (!shutdownCompleted && launcher?.ownedPid) {
      event.preventDefault();
      void quitAppAndStopDaemon();
    }
  });

  process.on('exit', () => {
    launcher?.stopIfOwnedSync();
  });
}
