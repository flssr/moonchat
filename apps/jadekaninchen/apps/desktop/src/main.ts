import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Tray } from 'electron';
import type { DesktopControlClient } from './control-client.js';
import { DaemonLauncher } from './daemon-launcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Electron renders the exact same built React SPA artifact (`apps/web/dist/index.html`) hosted by daemon.
const RENDERER_HTML = path.resolve(__dirname, '../../web/dist/index.html');
const PRELOAD_CJS = path.resolve(__dirname, './preload.cjs');

export const SECURE_WEB_PREFERENCES = {
  preload: PRELOAD_CJS,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
} as const;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let controlClient: DesktopControlClient | null = null;
const launcher = new DaemonLauncher({
  host: process.env.JK_CONTROL_HOST || '127.0.0.1',
  port: Number(process.env.JK_CONTROL_PORT || 17890),
  homeDir: process.env.JADEKANINCHEN_HOME,
});

function createTrayIcon() {
  // Minimal 16x16 inline SVG data URL icon (no external binary asset required)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" rx="4" fill="#38bdf8"/><circle cx="8" cy="8" r="4" fill="#0f1318"/></svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 860,
    minHeight: 580,
    title: 'Jadekaninchen Desktop',
    backgroundColor: '#0f1318',
    webPreferences: SECURE_WEB_PREFERENCES,
  });

  void win.loadFile(RENDERER_HTML);

  win.on('close', (event) => {
    if (!isQuitting) {
      // Minimize to system tray so 7x24 headless companion keeps running cleanly.
      event.preventDefault();
      win.hide();
    }
  });

  return win;
}

function setupTray(): void {
  tray = new Tray(createTrayIcon());
  tray.setToolTip('Jadekaninchen（点击打开控制面板）');

  const menu = Menu.buildFromTemplate([
    {
      label: '打开控制面板',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    { type: 'separator' },
    {
      label: '仅关闭窗口（保持守护进程后台运行）',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
    {
      label: '退出并停止本机托管守护进程',
      click: async () => {
        isQuitting = true;
        await launcher.stopIfOwned();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

function registerIpc(): void {
  ipcMain.handle(
    'jk:request',
    async (_event, req: { method: string; path: string; body?: unknown }) => {
      if (!controlClient) {
        throw new Error('Control API client is not initialized');
      }
      return controlClient.apiRequest(req.method, req.path, req.body);
    },
  );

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
        return controlClient.setMood(String(p.accountId), Number(p.value), typeof p.reason === 'string' ? p.reason : undefined);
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
        return controlClient.recallMemory(String(p.accountId), String(p.convKey), String(p.query ?? ''), Number(p.limit ?? 8));
      case 'getCost':
        return controlClient.getCost(String(p.accountId));
      case 'getProactive':
        return controlClient.getProactive(String(p.accountId));
      case 'getLogs':
        return controlClient.getLogs(Number(p.limit ?? 120), typeof p.accountId === 'string' ? p.accountId : undefined);
      default:
        throw new Error(`Unsupported control action: ${req.action}`);
    }
  });
}

void app.whenReady().then(async () => {
  try {
    const { client } = await launcher.ensureRunning();
    controlClient = client;
    registerIpc();
    setupTray();
    mainWindow = createWindow();

    app.on('activate', () => {
      if (!mainWindow) {
        mainWindow = createWindow();
      } else {
        mainWindow.show();
      }
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error('[jadekaninchen-desktop] Failed to start:', detail);
    dialog.showErrorBox(
      'Jadekaninchen 启动失败',
      `无法连接或启动本机守护进程：\n\n${detail}\n\n请确认已完成工作区构建（pnpm run build），或先手动运行 jk start 排查端口与环境问题。`,
    );
    await launcher.stopIfOwned().catch(() => {});
    app.exit(1);
  }
});

app.on('before-quit', () => {
  isQuitting = true;
});
