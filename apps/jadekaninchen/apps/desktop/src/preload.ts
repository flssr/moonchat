import { contextBridge, ipcRenderer } from 'electron';

/**
 * Narrow preload bridge: exposes ONLY Control API RPC methods to the renderer.
 * contextIsolation: true, nodeIntegration: false, sandbox: true.
 */
contextBridge.exposeInMainWorld('jkDesktop', {
  invoke: (action: string, payload?: unknown) =>
    ipcRenderer.invoke('jk:control', { action, payload }),
});
