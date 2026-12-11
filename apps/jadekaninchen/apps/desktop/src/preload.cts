import { contextBridge, ipcRenderer } from 'electron';

/**
 * Narrow preload bridge compiled explicitly to CommonJS (`dist/preload.cjs`)
 * so Electron's `sandbox: true` renderer loads it cleanly even in an ESM package.
 * Never exposes daemon port or X-JK-Token to the renderer.
 */
contextBridge.exposeInMainWorld('jkDesktop', {
  invoke: (action: string, payload?: unknown) =>
    ipcRenderer.invoke('jk:control', { action, payload }),
  request: (method: string, path: string, body?: unknown) =>
    ipcRenderer.invoke('jk:request', { method, path, body }),
  getAppMeta: () => ipcRenderer.invoke('jk:app-meta'),
  setAutoLaunch: (enabled: boolean) => ipcRenderer.invoke('jk:set-auto-launch', { enabled }),
  checkForUpdates: () => ipcRenderer.invoke('jk:check-updates'),
  pickDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke('jk:pick-directory', { defaultPath }),
  openExternal: (url: string) => ipcRenderer.invoke('jk:open-external', { url }),
});
