import { contextBridge, ipcRenderer } from "electron";

/**
 * Narrow preload bridge compiled explicitly to CommonJS (`dist/preload.cjs`)
 * so Electron's `sandbox: true` renderer loads it cleanly even in an ESM package.
 * Exposes ONLY boot metadata and native OS dialogs — never exposes secrets,
 * daemon port, or HTTP forwarding proxies.
 */
contextBridge.exposeInMainWorld("jkDesktop", {
  getAppMeta: () => ipcRenderer.invoke("jk:app-meta"),
  setAutoLaunch: (enabled: boolean) =>
    ipcRenderer.invoke("jk:set-auto-launch", { enabled }),
  checkForUpdates: () => ipcRenderer.invoke("jk:check-updates"),
  pickDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke("jk:pick-directory", { defaultPath }),
  openExternal: (url: string) =>
    ipcRenderer.invoke("jk:open-external", { url }),
});
