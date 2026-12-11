import { contextBridge, ipcRenderer } from 'electron';

/**
 * Narrow preload bridge compiled explicitly to CommonJS (`dist/preload.cjs`)
 * so Electron's `sandbox: true` renderer loads it cleanly even in an ESM package.
 */
contextBridge.exposeInMainWorld('jkDesktop', {
  invoke: (action: string, payload?: unknown) =>
    ipcRenderer.invoke('jk:control', { action, payload }),
  request: (method: string, path: string, body?: unknown) =>
    ipcRenderer.invoke('jk:request', { method, path, body }),
});
